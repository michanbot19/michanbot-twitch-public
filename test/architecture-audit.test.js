import test from "node:test";
import assert from "node:assert/strict";
import { identity, identityEnv } from "./support/twitch-identity.js";
import { twitchEventToMessage } from "../src/eventsub/normalize.ts";
import { enqueueTwitchMessage } from "../src/eventsub/queue.ts";
import { deliverReply } from "../src/delivery/service.ts";

// These tests characterize partial success: external actions have already
// succeeded when D1 marker writes fail. They do not imply exactly-once safety
// across concurrent Workers or subsequent independent redeliveries.

test("successful Queue enqueue is acknowledged even if its D1 marker write fails", async () => {
  const input = twitchEventToMessage({
    broadcaster_user_id: "100000001",
    chatter_user_id: "21212",
    chatter_user_login: "viewer_21212",
    message_id: "evt-1",
    message: { text: "@example_bot hello" }
  }, identity);
  assert.ok(input);
  const jobs = [];
  const env = {
    ...identityEnv,
    TWITCH_REMINDERS_DB: {
      prepare(sql) {
        return {
          bind() { return this; },
          async run() {
            if (sql.includes("INSERT")) {
              throw new Error("simulated enqueue D1 outage");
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
  };
  const response = await enqueueTwitchMessage(env, input);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "OK");
  assert.deepEqual(jobs, [{ version: 1, message: input }]);
});

test("confirmed Twitch send is acknowledged even if its D1 marker write fails", async () => {
  const originalFetch = globalThis.fetch;
  const sends = [];
  globalThis.fetch = async (url, options) => {
    sends.push({ url: String(url), payload: JSON.parse(options.body) });
    return Response.json({ data: [{ is_sent: true, message_id: "twitch-sent" }] });
  };
  try {
    const writes = [];
    const env = {
    ...identityEnv,
      TWITCH_CLIENT_ID: "test-client",
      MICHANBOT_TOKENS: {
        async get(key) {
          if (key === "bot_oauth") {
            return { access_token: "cached", expires_at: Date.now() + 3600000 };
          }
          return null;
        }
      },
      TWITCH_REMINDERS_DB: {
        prepare(sql) {
          let boundKey = null;
          return {
            bind(...args) {
              if (sql.includes("INSERT")) boundKey = args[0];
              return this;
            },
            async run() {
              if (sql.includes("INSERT")) {
                writes.push(boundKey);
                throw new Error("simulated delivery D1 outage");
              }
              return { meta: { changes: 1 } };
            },
            async all() { return { results: [] }; }
          };
        }
      }
    };
    const outcome = await deliverReply(env, {
      platform: "twitch",
      channelId: "100000001",
      messageId: "msg-1",
      username: "viewer_21212",
      text: "Hello!"
    });
    assert.deepEqual(outcome, {
      delivered: true,
      duplicate: false,
      twitchMessageId: "twitch-sent"
    });
    assert.equal(sends.length, 1);
    assert.equal(sends[0].url, "https://api.twitch.tv/helix/chat/messages");
    assert.equal(sends[0].payload.message, "@viewer_21212 Hello!");
    assert.deepEqual(writes, ["sent:twitch:100000001:msg-1"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
