import test from "node:test";
import assert from "node:assert/strict";
import { configKv, identity, identityEnv } from "./support/twitch-identity.js";
import { calculateTiming } from "../src/reminders/timing.ts";
import { SETTINGS } from "../src/reminders/shared.ts";
import { buildReminderPrompt } from "../src/reminders/prompt.ts";
import {
  DEFAULT_REMINDER_INSTRUCTIONS,
  DEFAULT_REMINDER_INTERVAL_MINUTES,
  DEFAULT_REMINDER_LANGUAGE,
  MAX_REMINDER_INSTRUCTIONS_LENGTH,
  TWITCH_REMINDERS_KEY,
  buildDefaultReminderConfig,
  loadTwitchReminderConfig,
  parseTwitchReminderConfig
} from "../src/reminders/config.ts";
import {
  ensureTable, claimSlot, updateSlot, loadPrevious, cleanupOld
} from "../src/reminders/repository.ts";
import { runReminderCheck } from "../src/reminders.ts";
import { runReminderCheck as internalCheck } from "../src/reminders/service.ts";

test("reminder public facade preserves the exact orchestrator export", () => {
  assert.strictEqual(runReminderCheck, internalCheck);
});

test("offline and invalid stream start never produce due reminders", () => {
  assert.deepEqual(calculateTiming({
    online: false, streamId: null, startedAt: null
  }, Date.now()), { due: false, reason: "offline" });
  assert.deepEqual(calculateTiming({
    online: true, streamId: "s", startedAt: "not-a-date"
  }, Date.now()), { due: false, reason: "invalid_start_time" });
});

test("thirty-minute slots and 150-second grace window retain exact boundaries", () => {
  const start = Date.parse("2026-11-19T00:00:00.000Z");
  const stream = {
    online: true, streamId: "s", startedAt: new Date(start).toISOString()
  };
  const before = calculateTiming(stream, start + SETTINGS.intervalMs - 1);
  assert.equal(before.reason, "too_early");
  assert.equal(before.nextReminderAt, new Date(start + SETTINGS.intervalMs).toISOString());
  const due = calculateTiming(stream, start + SETTINGS.intervalMs);
  assert.equal(due.due, true);
  assert.equal(due.reason, "due");
  assert.equal(due.slot, 1);
  assert.equal(due.target, start + SETTINGS.intervalMs);
  assert.equal(due.scheduledAt, new Date(start + SETTINGS.intervalMs).toISOString());
  assert.equal(due.nextReminderAt, new Date(start + 2 * SETTINGS.intervalMs).toISOString());
  assert.equal(calculateTiming(stream, start + SETTINGS.intervalMs + SETTINGS.graceMs).due, true);
  assert.deepEqual(calculateTiming(stream, start + SETTINGS.intervalMs + SETTINGS.graceMs + 1).reason, "outside_grace_window");
  assert.equal(calculateTiming(stream, start + 2 * SETTINGS.intervalMs).slot, 2);
});

test("calculateTiming supports custom reminder intervals (e.g. 15m and 60m)", () => {
  const start = Date.parse("2026-11-19T00:00:00.000Z");
  const stream = {
    online: true, streamId: "s", startedAt: new Date(start).toISOString()
  };
  const fifteenMs = 15 * 60 * 1000;
  assert.equal(calculateTiming(stream, start + fifteenMs - 1, fifteenMs).reason, "too_early");
  const due15 = calculateTiming(stream, start + fifteenMs, fifteenMs);
  assert.equal(due15.due, true);
  assert.equal(due15.slot, 1);
  assert.equal(due15.nextReminderAt, new Date(start + 2 * fifteenMs).toISOString());
  assert.equal(calculateTiming(stream, start + 3 * fifteenMs, fifteenMs).slot, 3);

  const sixtyMs = 60 * 60 * 1000;
  assert.equal(calculateTiming(stream, start + 30 * 60 * 1000, sixtyMs).reason, "too_early");
  const due60 = calculateTiming(stream, start + sixtyMs + 10_000, sixtyMs);
  assert.equal(due60.due, true);
  assert.equal(due60.slot, 1);
});

test("reminder prompt keeps theme rotation for defaults and applies custom operator instructions cleanly", () => {
  const one = buildReminderPrompt(1, []);
  const nine = buildReminderPrompt(9, []);
  assert.match(one, /rest their eyes from the screen/);
  assert.match(nine, /rest their eyes from the screen/);
  assert.match(one, /None yet/);
  assert.match(one, /Write naturally in English/);

  const thai = buildReminderPrompt(2, ["Previous 1", "Previous 2"], "Thai");
  assert.match(thai, /Write naturally in Thai/);
  assert.match(thai, /1\. Previous 1\n2\. Previous 2/);

  const defaultExplicit = buildReminderPrompt(1, [], {
    language: "Japanese",
    instructions: DEFAULT_REMINDER_INSTRUCTIONS
  });
  assert.match(defaultExplicit, /Write naturally in Japanese/);
  assert.match(defaultExplicit, /rest their eyes from the screen/);

  const custom = buildReminderPrompt(1, ["Prev msg"], {
    language: "Japanese",
    instructions: "Remind everyone to hydrate and stretch their wrists during art stream."
  });
  assert.match(custom, /Write naturally in Japanese/);
  assert.match(custom, /Remind everyone to hydrate and stretch their wrists during art stream\./);
  assert.doesNotMatch(custom, /rest their eyes from the screen/);
  assert.match(custom, /1\. Prev msg/);
});

test("reminder config parses defaults, env language fallback, custom KV values, and rejects invalid input", async () => {
  const def = buildDefaultReminderConfig();
  assert.equal(def.intervalMinutes, DEFAULT_REMINDER_INTERVAL_MINUTES);
  assert.equal(def.language, DEFAULT_REMINDER_LANGUAGE);
  assert.equal(def.instructions, DEFAULT_REMINDER_INSTRUCTIONS);

  assert.equal(buildDefaultReminderConfig({ REMINDER_LANGUAGE: "Thai" }).language, "Thai");
  assert.throws(
    () => buildDefaultReminderConfig({ REMINDER_LANGUAGE: "Spanish" }),
    /Unsupported REMINDER_LANGUAGE/
  );

  // Unset KV returns defaults (respecting REMINDER_LANGUAGE fallback).
  const loadedDefault = await loadTwitchReminderConfig({
    REMINDER_LANGUAGE: "Japanese",
    TWITCH_CONFIG: configKv("Instructions")
  });
  assert.equal(loadedDefault.intervalMinutes, 30);
  assert.equal(loadedDefault.language, "Japanese");
  assert.equal(loadedDefault.instructions, DEFAULT_REMINDER_INSTRUCTIONS);

  // Valid custom KV overrides interval, language, and multi-line instructions.
  const loadedCustom = await loadTwitchReminderConfig({
    REMINDER_LANGUAGE: "Thai",
    TWITCH_CONFIG: configKv("Instructions", null, {
      [TWITCH_REMINDERS_KEY]: JSON.stringify({
        intervalMinutes: 45,
        language: "English",
        instructions: "Line 1\r\nLine 2  "
      })
    })
  });
  assert.deepEqual(loadedCustom, {
    intervalMinutes: 45,
    language: "English",
    instructions: "Line 1\nLine 2"
  });

  // Validation errors.
  assert.throws(() => parseTwitchReminderConfig(null), /JSON object/);
  assert.throws(() => parseTwitchReminderConfig([]), /JSON object/);
  assert.throws(() => parseTwitchReminderConfig({ intervalMinutes: 4 }), /whole number between 5 and 240/);
  assert.throws(() => parseTwitchReminderConfig({ intervalMinutes: 241 }), /whole number between 5 and 240/);
  assert.throws(() => parseTwitchReminderConfig({ intervalMinutes: 15.5 }), /whole number between 5 and 240/);
  assert.throws(() => parseTwitchReminderConfig({ language: "French" }), /must be one of/);
  assert.throws(() => parseTwitchReminderConfig({ instructions: "   " }), /1-2000 characters/);
  assert.throws(
    () => parseTwitchReminderConfig({ instructions: "x".repeat(MAX_REMINDER_INSTRUCTIONS_LENGTH + 1) }),
    /1-2000 characters/
  );
  await assert.rejects(
    loadTwitchReminderConfig({
      TWITCH_CONFIG: configKv("Instructions", null, { [TWITCH_REMINDERS_KEY]: "{broken" })
    }),
    /invalid JSON/
  );
});

test("runReminderCheck respects custom KV interval, language, and instructions when enabled", async () => {
  const startedAt = new Date(Date.now() - 15 * 60 * 1000 - 1000).toISOString();
  const brainCalls = [];
  const sentMessages = [];
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.includes("/helix/streams")) {
      return Response.json({
        data: [{ id: "stream-custom", user_id: identity.broadcasterId, type: "live", started_at: startedAt }]
      });
    }
    if (u.includes("/helix/chat/messages")) {
      sentMessages.push(JSON.parse(init.body).message);
      return Response.json({ data: [{ is_sent: true, message_id: "rem-custom-1" }] });
    }
    throw new Error(`unexpected URL: ${u}`);
  };
  try {
    const env = {
      ...identityEnv,
      TWITCH_CLIENT_ID: "client",
      TWITCH_CONFIG: configKv("Twitch chat policy", null, {
        features: JSON.stringify({ reminders: { enabled: true } }),
        [TWITCH_REMINDERS_KEY]: JSON.stringify({
          intervalMinutes: 15,
          language: "Japanese",
          instructions: "Post a cheerful hydration and hand-stretch check-in."
        })
      }),
      MICHANBOT_TOKENS: {
        async get() { return { access_token: "cached", expires_at: Date.now() + 3600000 }; }
      },
      MICHANBOT_BRAIN: {
        async generateText(input) {
          brainCalls.push(input);
          return { text: "お水を飲んで手首をほぐそうね！", model: "test" };
        }
      },
      TWITCH_REMINDERS_DB: fakeDb({ changes: 1 })
    };

    const result = await runReminderCheck(env);
    assert.deepEqual(result, { delivered: true, slot: 1 });
    assert.equal(brainCalls.length, 1);
    assert.equal(brainCalls[0].language, "Japanese");
    assert.match(brainCalls[0].prompt, /Post a cheerful hydration and hand-stretch check-in\./);
    assert.doesNotMatch(brainCalls[0].prompt, /rest their eyes from the screen/);
    assert.deepEqual(sentMessages, ["お水を飲んで手首をほぐそうね！"]);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

function fakeDb({ changes = 1, rows = [] } = {}) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      const call = { sql, values: [] };
      calls.push(call);
      return {
        bind(...values) { call.values = values; return this; },
        async run() { return { meta: { changes } }; },
        async all() { return { results: rows }; }
      };
    }
  };
}

test("D1 repository preserves CREATE/INSERT OR IGNORE and primary key claim semantics", async () => {
  const db = fakeDb({ changes: 1 });
  await ensureTable(db);
  assert.match(db.calls[0].sql, /PRIMARY KEY \(stream_id, slot\)/);
  assert.equal(await claimSlot(db, "stream-id", 2), true);
  assert.match(db.calls[1].sql, /INSERT OR IGNORE/);
  assert.deepEqual(db.calls[1].values.slice(0, 2), ["stream-id", 2]);
  assert.equal(db.calls[1].values.length, 3);
  assert.equal(await claimSlot(fakeDb({ changes: 0 }), "stream-id", 2), false);
});

test("D1 repository preserves sent/failed updates, history, and cleanup", async () => {
  const db = fakeDb({ rows: [{ message_text: "hi" }, { message_text: "" }, { message_text: null }] });
  await updateSlot(db, "s", 1, "sent", "hello");
  assert.deepEqual(db.calls[0].values.slice(0, 2), ["sent", "hello"]);
  assert.equal(typeof db.calls[0].values[2], "number");
  assert.deepEqual(db.calls[0].values.slice(3), ["s", 1]);
  await updateSlot(db, "s", 1, "failed");
  assert.deepEqual(db.calls[1].values, ["failed", null, null, "s", 1]);
  assert.deepEqual(await loadPrevious(db, "s"), ["hi"]);
  assert.match(db.calls[2].sql, /ORDER BY slot DESC/);
  assert.match(db.calls[2].sql, /LIMIT 3/);
  await cleanupOld(db);
  assert.match(db.calls[3].sql, /DELETE FROM twitch_break_reminders/);
  assert.equal(typeof db.calls[3].values[0], "number");
});
