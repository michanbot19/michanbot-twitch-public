import test from "node:test";
import assert from "node:assert/strict";
import { identityEnv } from "./support/twitch-identity.js";
import { enqueueTwitchMessage } from "../src/eventsub/queue.ts";
import { deliverReply } from "../src/delivery/service.ts";

const input = {
  platform: "twitch",
  channelId: "100000001",
  userId: "123",
  username: "viewer_1",
  messageId: "msg-1",
  text: "@example_bot hi",
  languageText: "hi",
  sourceChannelId: "100000001",
  sourceChannelLogin: "example_streamer",
  sourceMessageId: "msg-1",
  sharedChat: false,
  reply: null,
  context: []
};

test("Queue failure still propagates and does not mark as enqueued", async () => {
  const writes = [];
  await assert.rejects(
    enqueueTwitchMessage({
      ...identityEnv,
      TWITCH_REMINDERS_DB: {
        prepare(sql) {
          return {
            bind(...args) {
              if (sql.includes("INSERT")) writes.push(args);
              return this;
            },
            async run() { return { meta: { changes: 1 } }; },
            async all() { return { results: [] }; }
          };
        }
      },
      MICHANBOT_QUEUE: {
        async send() { throw new Error("queue unavailable"); }
      }
    }, input),
    /queue unavailable/
  );
  assert.deepEqual(writes, []);
});

test("D1 lookup outage fails closed before enqueueing a mention", async () => {
  const actions = [];
  await assert.rejects(
    enqueueTwitchMessage({
      ...identityEnv,
      TWITCH_REMINDERS_DB: {
        prepare(sql) {
          return {
            bind() { return this; },
            async run() {
              if (sql.includes("INSERT")) actions.push("insert");
              return { meta: { changes: 1 } };
            },
            async all() { throw new Error("read unavailable"); }
          };
        }
      },
      MICHANBOT_QUEUE: {
        async send() { actions.push("send"); }
      }
    }, input),
    /read unavailable/
  );
  assert.deepEqual(actions, []);
});

test("missing queue binding fails before reading D1", async () => {
  const actions = [];
  await assert.rejects(
    enqueueTwitchMessage({
      ...identityEnv,
      TWITCH_REMINDERS_DB: {
        prepare() { actions.push("prepare"); throw new Error("must not query D1"); }
      }
    }, input),
    /MICHANBOT_QUEUE binding is missing or invalid/
  );
  assert.deepEqual(actions, []);
});

test("confirmed Twitch API delivery returns success even when sent-marker persistence fails", async () => {
  const oldFetch = globalThis.fetch;
  const logs = [];
  const oldError = console.error;
  console.error = (...args) => { logs.push(args); };
  const calls = [];
  globalThis.fetch = async () => {
    calls.push("twitch");
    return Response.json({ data: [{ is_sent: true, message_id: "tw-123" }] });
  };
  try {
    const response = await deliverReply({
      ...identityEnv,
      TWITCH_CLIENT_ID: "id",
      MICHANBOT_TOKENS: {
        async get(key) {
          if (key === "bot_oauth") return { access_token: "token", expires_at: Date.now() + 600000 };
          return null;
        }
      },
      TWITCH_REMINDERS_DB: {
        prepare(sql) {
          return {
            bind() { return this; },
            async run() {
              if (sql.includes("INSERT")) {
                throw new Error("do-not-expose-this-error-message");
              }
              return { meta: { changes: 1 } };
            },
            async all() { return { results: [] }; }
          };
        }
      }
    }, {
      platform: "twitch",
      channelId: "100000001",
      messageId: "msg-1",
      username: "viewer_1",
      text: "test"
    });
    assert.deepEqual(response, {
      delivered: true,
      duplicate: false,
      twitchMessageId: "tw-123"
    });
    assert.deepEqual(calls, ["twitch"]);
    assert.equal(logs.length, 1);
    const logged = JSON.parse(logs[0][0]);
    assert.equal(logged.event, "delivery_marker_write_failed");
    assert.equal(logged.messageId, "msg-1");
    assert.equal(logged.reason, "Error");
    assert.ok(!JSON.stringify(logged).includes("do-not-expose-this-error-message"));
  } finally {
    globalThis.fetch = oldFetch;
    console.error = oldError;
  }
});

test("Queue marker-write failure is logged and still acknowledges signed chat enqueue", async () => {
  const logs = [];
  const oldError = console.error;
  console.error = (...args) => { logs.push(args); };
  try {
    const jobs = [];
    const response = await enqueueTwitchMessage({
      ...identityEnv,
      TWITCH_REMINDERS_DB: {
        prepare(sql) {
          return {
            bind() { return this; },
            async run() {
              if (sql.includes("INSERT")) {
                throw new Error("do-not-expose-queue-message");
              }
              return { meta: { changes: 1 } };
            },
            async all() { return { results: [] }; }
          };
        }
      },
      MICHANBOT_QUEUE: {
        async send(job) { jobs.push(job); }
      }
    }, input);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "OK");
    assert.deepEqual(jobs, [{ version: 1, message: input }]);
    assert.equal(logs.length, 1);
    assert.match(logs[0][0], /enqueue marker write failed/);
    assert.equal(logs[0][1].messageId, "msg-1");
    assert.equal(logs[0][1].reason, "Error");
    assert.ok(!JSON.stringify(logs).includes("do-not-expose-queue-message"));
  } finally {
    console.error = oldError;
  }
});
