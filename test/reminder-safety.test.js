import test from "node:test";
import assert from "node:assert/strict";
import { configKv, identityEnv } from "./support/twitch-identity.js";
import { deliverIfLive } from "../src/reminders/twitch.ts";
import { runReminderCheck } from "../src/reminders.ts";

const STARTED_AT_OFFSET = 30 * 60 * 1000 + 1000;

function harness({ restart = false, rejectSend = false } = {}) {
  const startedAt = new Date(Date.now() - STARTED_AT_OFFSET).toISOString();
  const operations = [];
  let streamReads = 0;
  const env = {
    ...identityEnv,
    TWITCH_CLIENT_ID: "test-client",
    TWITCH_CONFIG: configKv("Twitch-only reminder policy", null, {
      features: JSON.stringify({ reminders: { enabled: true } })
    }),
    MICHANBOT_TOKENS: {
      async get() {
        return { access_token: "cached", expires_at: Date.now() + 3600000 };
      }
    },
    MICHANBOT_BRAIN: {
      async generateText() {
        operations.push({ kind: "brain" });
        return { text: "ทุกคนมาพักสายตาและจิบน้ำกันหน่อยนะคะ", model: "test" };
      }
    },
    TWITCH_REMINDERS_DB: {
      prepare(sql) {
        const op = { kind: "d1", sql, values: [] };
        operations.push(op);
        return {
          bind(...values) { op.values = values; return this; },
          async run() { return { meta: { changes: 1 } }; },
          async all() { return { results: [] }; }
        };
      }
    }
  };
  const fetchMock = async (url) => {
    const address = String(url);
    if (address.includes("/helix/streams")) {
      streamReads++;
      operations.push({ kind: "stream" });
      return Response.json({
        data: [{
          id: restart && streamReads > 1 ? "new-stream" : "original-stream",
          user_id: "100000001", type: "live", started_at: startedAt
        }]
      });
    }
    if (address.includes("/helix/chat/messages")) {
      operations.push({ kind: "send" });
      return Response.json({
        data: [{
          is_sent: !rejectSend,
          drop_reason: rejectSend ? { code: "test_drop" } : null
        }]
      });
    }
    throw new Error("unexpected URL");
  };
  return { env, operations, fetchMock, startedAt };
}

test("stream restart after generation skips chat send and records skipped D1 slot", async () => {
  const previous = globalThis.fetch;
  const { env, operations, fetchMock } = harness({ restart: true });
  globalThis.fetch = fetchMock;
  try {
    assert.deepEqual(await runReminderCheck(env), {
      delivered: false, reason: "stream_restarted"
    });
    assert.equal(operations.filter(x => x.kind === "brain").length, 1);
    assert.equal(operations.filter(x => x.kind === "stream").length, 2);
    assert.equal(operations.filter(x => x.kind === "send").length, 0);
    const update = operations.find(x => x.kind === "d1" && x.sql.includes("UPDATE twitch_break_reminders"));
    assert.equal(update.values[0], "skipped");
  } finally {
    globalThis.fetch = previous;
  }
});

test("late slot is never sent, even if the stream is still live", async () => {
  const previous = globalThis.fetch;
  const { env, operations, fetchMock, startedAt } = harness();
  globalThis.fetch = fetchMock;
  try {
    assert.deepEqual(await deliverIfLive(
      env, { online: true, streamId: "original-stream", startedAt },
      "สวัสดีค่ะ", Date.now() - 151000
    ), { delivered: false, reason: "too_late" });
    assert.equal(operations.filter(x => x.kind === "send").length, 0);
  } finally {
    globalThis.fetch = previous;
  }
});

test("rejected Twitch send records failed slot, never sent, and stops cleanup", async () => {
  const previous = globalThis.fetch;
  const { env, operations, fetchMock } = harness({ rejectSend: true });
  globalThis.fetch = fetchMock;
  try {
    assert.deepEqual(await runReminderCheck(env), {
      skipped: true, reason: "reminder_failed"
    });
    assert.equal(operations.filter(x => x.kind === "send").length, 1);
    const updates = operations.filter(x => x.kind === "d1" && x.sql.includes("UPDATE twitch_break_reminders"));
    assert.equal(updates.length, 1);
    assert.equal(updates[0].values[0], "failed");
    assert.equal(operations.filter(x => x.kind === "d1" && x.sql.includes("DELETE FROM twitch_break_reminders")).length, 0);
  } finally {
    globalThis.fetch = previous;
  }
});
