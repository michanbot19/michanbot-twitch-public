import test from "node:test";
import assert from "node:assert/strict";
import { identity, identityEnv } from "./support/twitch-identity.js";
import { createHmac } from "node:crypto";
import { CONFIG as typedConfig } from "../src/config.ts";
import * as typedUtils from "../src/utils.ts";
import * as typedOAuth from "../src/oauth.ts";
import * as typedEventSub from "../src/eventsub.ts";
import * as typedDelivery from "../src/delivery.ts";
import * as typedReminders from "../src/reminders.ts";

test("TypeScript modules expose the expected public entrypoints", () => {
  assert.equal(identity.broadcasterLogin, "example_streamer");
  assert.equal(identity.botLogin, "example_bot");
  assert.equal(typedConfig.enqueueDeduplicationSeconds, 3600);
  for (const [module, names] of [
    [typedUtils, ["jsonResponse", "textResponse", "errorMessage"]],
    [typedOAuth, ["getBotAccessToken", "startOAuth", "finishOAuth"]],
    [typedEventSub, ["twitchEventToMessage", "verifyTwitchSignature", "handleTwitchWebhook"]],
    [typedDelivery, ["deliverReply"]],
    [typedReminders, ["runReminderCheck"]]
  ]) {
    for (const name of names) assert.equal(typeof module[name], "function", name);
  }
});

test("OAuth keeps a valid cached bot token without network or writes", async () => {
  const actions = [];
  const token = await typedOAuth.getBotAccessToken({
    MICHANBOT_TOKENS: {
      async get(key, type) {
        actions.push([key, type]);
        return { access_token: "cached-token", expires_at: Date.now() + 3600000 };
      },
      async put() { throw new Error("must not write"); }
    }
  });
  assert.equal(token, "cached-token");
  assert.deepEqual(actions, [["bot_oauth", "json"]]);
});

test("OAuth fails closed when token is missing or cannot refresh", async () => {
  const env = { MICHANBOT_TOKENS: { async get() { return null; } } };
  await assert.rejects(typedOAuth.getBotAccessToken(env), /token missing/i);
  const expired = { MICHANBOT_TOKENS: { async get() { return { access_token: "old", expires_at: 1 }; } } };
  await assert.rejects(typedOAuth.getBotAccessToken(expired), /refresh token missing/i);
});

test("verified Twitch EventSub enqueues version-one message exactly once", async () => {
  const id = "verified-id";
  const timestamp = new Date().toISOString();
  const raw = JSON.stringify({
    subscription: {
      type: "channel.chat.message",
      condition: { broadcaster_user_id: "100000001", user_id: "200000002" }
    },
    event: {
      broadcaster_user_id: "100000001",
      chatter_user_id: "987",
      chatter_user_login: "viewer_123",
      message_id: "m123",
      message: { text: "@example_bot hi", fragments: [{ type: "text", text: "@example_bot hi" }] }
    }
  });
  const signature = "sha256=" + createHmac("sha256", "test-secret")
    .update(id + timestamp + raw).digest("hex");
  const request = () => new Request("https://twitch.example/twitch", {
    method: "POST",
    headers: {
      "Twitch-Eventsub-Message-Id": id,
      "Twitch-Eventsub-Message-Timestamp": timestamp,
      "Twitch-Eventsub-Message-Signature": signature,
      "Twitch-Eventsub-Message-Type": "notification"
    },
    body: raw
  });
  const keys = new Set();
  const jobs = [];
  const env = {
    ...identityEnv,
    TWITCH_EVENTSUB_SECRET: "test-secret",
    TWITCH_REMINDERS_DB: {
      prepare(sql) {
        let bound = [];
        return {
          bind(...args) { bound = args; return this; },
          async run() {
            if (sql.includes("INSERT")) keys.add(bound[0]);
            return { meta: { changes: 1 } };
          },
          async all() {
            return {
              results: bound.slice(0, 2).some(k => keys.has(k)) ? [{ dedup_key: bound[0] }] : []
            };
          }
        };
      }
    },
    MICHANBOT_QUEUE: { async send(job) { jobs.push(job); } }
  };
  assert.equal((await typedEventSub.handleTwitchWebhook(request(), env)).status, 200);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].version, 1);
  assert.equal(jobs[0].message.channelId, "100000001");
  assert.equal(jobs[0].message.messageId, "m123");
  assert.equal(jobs[0].message.languageText, "@example_bot hi");
  assert.equal((await typedEventSub.handleTwitchWebhook(request(), env)).status, 200);
  assert.equal(jobs.length, 1);
});

test("Twitch delivery rejects malformed request before contacting bindings", async () => {
  await assert.rejects(typedDelivery.deliverReply(identityEnv, {
    platform: "twitch", channelId: "wrong", messageId: "m1", username: "viewer", text: "hi"
  }), /Invalid Twitch delivery request/);
});

test("Twitch delivery honors both old and new deduplication keys in D1", async () => {
  for (const key of ["sent:twitch:100000001:m1", "sent:m1"]) {
    const lookedUp = [];
    const env = {
      ...identityEnv,
      TWITCH_REMINDERS_DB: {
        prepare(sql) {
          let bound = [];
          return {
            bind(...args) { bound = args; return this; },
            async run() {
              if (sql.includes("INSERT")) {
                throw new Error("should never mark duplicate again");
              }
              return { meta: { changes: 1 } };
            },
            async all() {
              lookedUp.push(...bound.slice(0, 2));
              return {
                results: bound.slice(0, 2).includes(key) ? [{ dedup_key: key }] : []
              };
            }
          };
        }
      }
    };
    const response = await typedDelivery.deliverReply(env, {
      platform: "twitch", channelId: "100000001", messageId: "m1",
      username: "viewer", text: "hello"
    });
    assert.deepEqual(response, { delivered: true, duplicate: true });
    assert.deepEqual(lookedUp, ["sent:twitch:100000001:m1", "sent:m1"]);
  }
});

test("offline reminder check does not query D1 or call Brain", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return Response.json({ data: [] });
  };
  try {
    const env = {
      ...identityEnv,
      TWITCH_CLIENT_ID: "client",
      TWITCH_CONFIG: {
        async get(key) {
          return key === "features" ? JSON.stringify({ reminders: { enabled: true } }) : null;
        }
      },
      MICHANBOT_TOKENS: {
        async get(key, type) {
          assert.equal(key, "bot_oauth");
          assert.equal(type, "json");
          return { access_token: "cached", expires_at: Date.now() + 3600000 };
        }
      },
      TWITCH_REMINDERS_DB: {
        prepare() { throw new Error("should not access D1 offline"); }
      },
      MICHANBOT_BRAIN: {
        async generateText() { throw new Error("should not generate offline"); }
      }
    };
    assert.deepEqual(await typedReminders.runReminderCheck(env), {
      skipped: true, reason: "offline"
    });
    assert.equal(calls.length, 1);
    assert.match(calls[0], /helix\/streams/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("break reminder is ON by default and skips without calling Twitch, D1, or Brain when disabled or Core is OFF", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return Response.json({ data: [] });
  };
  try {
    // 1. Default ON (no features key in KV) proceeds to Twitch stream check.
    const defaultEnv = {
      ...identityEnv,
      TWITCH_CLIENT_ID: "client",
      TWITCH_CONFIG: { async get() { return null; } },
      MICHANBOT_TOKENS: {
        async get() {
          return { access_token: "bot-token", expires_at: Date.now() + 600_000 };
        }
      },
      TWITCH_REMINDERS_DB: {
        prepare() { throw new Error("offline stream check must not query D1"); }
      },
      MICHANBOT_BRAIN: {
        async generateText() { throw new Error("offline stream check must not call Brain"); }
      }
    };
    assert.deepEqual(await typedReminders.runReminderCheck(defaultEnv), {
      skipped: true, reason: "offline"
    });
    assert.equal(calls.length, 1);

    // 2. Explicitly disabled in KV (or Core OFF) skips before touching Twitch, D1, or Brain.
    globalThis.fetch = async () => { throw new Error("must not call Twitch when disabled"); };
    for (const featuresJson of [
      JSON.stringify({ reminders: { enabled: false } }),
      JSON.stringify({ core: { enabled: false } })
    ]) {
      const disabledEnv = {
        ...identityEnv,
        TWITCH_CLIENT_ID: "client",
        TWITCH_CONFIG: { async get(key) { return key === "features" ? featuresJson : null; } },
        TWITCH_REMINDERS_DB: {
          prepare() { throw new Error("must not access D1 when disabled"); }
        },
        MICHANBOT_BRAIN: {
          async generateText() { throw new Error("must not call Brain when disabled"); }
        }
      };
      assert.deepEqual(await typedReminders.runReminderCheck(disabledEnv), {
        skipped: true, reason: "disabled"
      });
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});
