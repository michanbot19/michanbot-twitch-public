import test from "node:test";
import assert from "node:assert/strict";
import { configKv, identityEnv } from "./support/twitch-identity.js";
import { existsSync, readFileSync } from "node:fs";
import { parseJsonc } from "../scripts/check-fork-config.mjs";
import { SETTINGS } from "../src/reminders/shared.ts";
import { runReminderCleanup } from "../src/reminders/cleanup.ts";
import { runReminderCheck } from "../src/reminders/service.ts";
import {
  REMINDER_CHECK_CRON,
  REMINDER_CLEANUP_CRON,
  dispatchReminderCron
} from "../src/reminders/schedule.ts";

function fakeReminderDatabase({ failDelete = false } = {}) {
  const queries = [];
  const db = {
    prepare(sql) {
      const query = { sql, args: [] };
      queries.push(query);
      return {
        bind(...args) { query.args = args; return this; },
        async run() {
          if (failDelete && sql.includes("DELETE FROM twitch_break_reminders")) {
            throw new Error("simulated D1 retention failure");
          }
          return { meta: { changes: 1 } };
        },
        async all() { return { results: [] }; }
      };
    }
  };
  return { db, queries };
}

test("Wrangler declares both distinct UTC cron expressions", () => {
  const candidates = [new URL("../wrangler.example.jsonc", import.meta.url)];
  const localUrl = new URL("../wrangler.jsonc", import.meta.url);
  if (existsSync(localUrl)) candidates.push(localUrl);
  for (const configUrl of candidates) {
    const wrangler = parseJsonc(readFileSync(configUrl, "utf8"));
    assert.deepEqual(wrangler.triggers.crons, [REMINDER_CHECK_CRON, REMINDER_CLEANUP_CRON]);
  }
  assert.equal(REMINDER_CHECK_CRON, "* * * * *");
  assert.equal(REMINDER_CLEANUP_CRON, "0 0 * * *");
});

test("daily cleanup runs with reminders disabled and without Twitch/Brain/OAuth", async () => {
  const { db, queries } = fakeReminderDatabase();
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("daily cleanup must not contact Twitch"); };
  const started = Date.now();
  try {
    const env = { MODULE_REMINDERS: "disabled", TWITCH_REMINDERS_DB: db };
    assert.equal(await dispatchReminderCron(REMINDER_CLEANUP_CRON, env), true);
    assert.equal(queries.length, 4);
    assert.match(queries[0].sql, /CREATE TABLE IF NOT EXISTS twitch_break_reminders/);
    assert.match(queries[1].sql, /DELETE FROM twitch_break_reminders/);
    assert.equal(queries[1].args.length, 1);
    const cutoff = queries[1].args[0];
    assert.ok(cutoff >= started - SETTINGS.retentionMs);
    assert.ok(cutoff <= Date.now() - SETTINGS.retentionMs);
    assert.match(queries[2].sql, /CREATE TABLE IF NOT EXISTS twitch_message_dedup/);
    assert.match(queries[3].sql, /DELETE FROM twitch_message_dedup/);
    assert.equal(queries[3].args.length, 1);
    assert.ok(queries[3].args[0] >= started);
    assert.equal(queries.filter(q => q.sql.includes("UPDATE twitch_break_reminders")).length, 0);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test("daily cleanup is independent of missing or invalid delivery/reminder selectors", async () => {
  const { db, queries } = fakeReminderDatabase();
  const env = {
    MODULE_REMINDERS: "unknown-value",
    MODULE_DELIVERY: "disabled",
    TWITCH_REMINDERS_DB: db
  };
  assert.equal(await dispatchReminderCron(REMINDER_CLEANUP_CRON, env), true);
  assert.equal(queries.filter(q => q.sql.includes("DELETE FROM twitch_break_reminders")).length, 1);
});

test("disabled reminder check does not invoke send logic or D1 maintenance", async () => {
  const env = {
    MODULE_REMINDERS: "disabled",
    TWITCH_REMINDERS_DB: {
      prepare() { throw new Error("minute cron should not access D1"); }
    }
  };
  assert.equal(await dispatchReminderCron(REMINDER_CHECK_CRON, env), true);
});

test("scheduler routes each cron to its own handler and ignores unknown schedules", async () => {
  const calls = [];
  const handlers = {
    async check() { calls.push("minute"); },
    async cleanup() { calls.push("daily"); }
  };
  assert.equal(await dispatchReminderCron(REMINDER_CHECK_CRON, {}, handlers), true);
  assert.deepEqual(calls, ["minute"]);
  assert.equal(await dispatchReminderCron(REMINDER_CLEANUP_CRON, {}, handlers), true);
  assert.deepEqual(calls, ["minute", "daily"]);
  assert.equal(await dispatchReminderCron("5 3 * * *", {}, handlers), false);
  assert.deepEqual(calls, ["minute", "daily"]);
});

test("a missing D1 binding makes daily maintenance fail explicitly", async () => {
  await assert.rejects(runReminderCleanup({ MODULE_REMINDERS: "disabled" }), /TWITCH_REMINDERS_DB unavailable/);
});

test("failed daily cleanup is reported without updating delivery status", async () => {
  const { db, queries } = fakeReminderDatabase({ failDelete: true });
  await assert.rejects(
    dispatchReminderCron(REMINDER_CLEANUP_CRON, {
      TWITCH_REMINDERS_DB: db,
      MODULE_REMINDERS: "disabled"
    }),
    /simulated D1 retention failure/
  );
  assert.equal(queries.filter(q => q.sql.includes("UPDATE twitch_break_reminders")).length, 0);
});

test("successful reminder stays sent even if later independent cleanup fails", async () => {
  const { db, queries } = fakeReminderDatabase({ failDelete: true });
  const oldFetch = globalThis.fetch;
  const startedAt = new Date(Date.now() - 30 * 60 * 1000 - 1000).toISOString();
  const requests = [];
  globalThis.fetch = async url => {
    const value = String(url);
    requests.push(value);
    if (value.includes("/helix/streams")) {
      return Response.json({
        data: [{
          id: "stream1",
          user_id: "100000001",
          type: "live",
          started_at: startedAt
        }]
      });
    }
    if (value.includes("/helix/chat/messages")) {
      return Response.json({ data: [{ is_sent: true, message_id: "reminder-ok" }] });
    }
    throw new Error("unexpected URL: " + value);
  };
  const env = {
    ...identityEnv,
    MODULE_REMINDERS: "native",
    TWITCH_CLIENT_ID: "client",
    TWITCH_CONFIG: configKv("Test-only Twitch reminder context.", null, {
      features: JSON.stringify({ reminders: { enabled: true } })
    }),
    TWITCH_REMINDERS_DB: db,
    MICHANBOT_TOKENS: {
      async get() { return { access_token: "cached", expires_at: Date.now() + 3600000 }; }
    },
    MICHANBOT_BRAIN: {
      async generateText() {
        return { text: "มาพักสายตาและจิบน้ำกันหน่อยนะคะ", model: "test" };
      }
    }
  };
  try {
    assert.deepEqual(await runReminderCheck(env), { delivered: true, slot: 1 });
    assert.equal(requests.filter(x => x.includes("/helix/chat/messages")).length, 1);
    assert.equal(queries.filter(q => q.sql.includes("DELETE FROM twitch_break_reminders")).length, 0);
    const updatesBefore = queries.filter(q => q.sql.includes("UPDATE twitch_break_reminders"));
    assert.deepEqual(updatesBefore.map(q => q.args[0]), ["sent"]);

    await assert.rejects(dispatchReminderCron(REMINDER_CLEANUP_CRON, env), /simulated D1 retention failure/);
    const updatesAfter = queries.filter(q => q.sql.includes("UPDATE twitch_break_reminders"));
    assert.deepEqual(updatesAfter.map(q => q.args[0]), ["sent"]);
    assert.equal(requests.filter(x => x.includes("/helix/chat/messages")).length, 1);
  } finally {
    globalThis.fetch = oldFetch;
  }
});
