import test from "node:test";
import assert from "node:assert/strict";
import { identity, identityEnv } from "./support/twitch-identity.js";
import { deliverReply } from "../src/delivery.ts";
import { deliverReply as internalDelivery } from "../src/delivery/service.ts";
import { validateDeliveryRequest } from "../src/delivery/validate.ts";
import {
  assertDeliveryTokenStore, deliverySentKey, isDeliveryDuplicate, markDeliverySent
} from "../src/delivery/dedup.ts";

const request = {
  platform: "twitch", channelId: "100000001",
  messageId: "m123", username: "viewer_1", text: "Hello!"
};

test("stable delivery entrypoint preserves implementation function identity", () => {
  assert.strictEqual(deliverReply, internalDelivery);
});

test("validation preserves strict Twitch channel, username and nonempty message rules", () => {
  assert.equal(validateDeliveryRequest(request, identity), undefined);
  for (const field of [
    { channelId: "other" },
    { username: "bad user" },
    { username: "@viewer" },
    { messageId: " " },
    { text: " " },
    { platform: "discord" }
  ]) {
    assert.throws(() => validateDeliveryRequest({ ...request, ...field }, identity), /Invalid Twitch delivery request/);
  }
});

test("deduplication keys, D1 lookup, and seven-day sent TTL remain unchanged", async () => {
  const lookups = [], writes = [];
  const before = Date.now();
  const env = {
    ...identityEnv,
    TWITCH_REMINDERS_DB: {
      prepare(sql) {
        let bound = [];
        return {
          bind(...args) { bound = args; return this; },
          async run() {
            if (sql.includes("INSERT")) writes.push(bound);
            return { meta: { changes: 1 } };
          },
          async all() {
            lookups.push(bound);
            return { results: [] };
          }
        };
      }
    }
  };
  assert.equal(deliverySentKey(request), "sent:twitch:100000001:m123");
  assert.equal(assertDeliveryTokenStore(env), undefined);
  assert.equal(await isDeliveryDuplicate(env, request), false);
  assert.equal(lookups.length, 1);
  assert.deepEqual(lookups[0].slice(0, 2), ["sent:twitch:100000001:m123", "sent:m123"]);
  await markDeliverySent(env, request);
  assert.equal(writes.length, 1);
  assert.equal(writes[0][0], "sent:twitch:100000001:m123");
  assert.ok(writes[0][1] >= before + 7 * 24 * 60 * 60 * 1000);
  assert.ok(writes[0][1] <= Date.now() + 7 * 24 * 60 * 60 * 1000);
});

test("both legacy and current sent keys suppress API delivery", async () => {
  for (const existing of ["sent:twitch:100000001:m123", "sent:m123"]) {
    const env = {
      ...identityEnv,
      TWITCH_REMINDERS_DB: {
        prepare(sql) {
          let bound = [];
          return {
            bind(...args) { bound = args; return this; },
            async run() {
              if (sql.includes("INSERT")) {
                throw new Error("duplicate cannot be marked again");
              }
              return { meta: { changes: 1 } };
            },
            async all() {
              return {
                results: bound.slice(0, 2).includes(existing) ? [{ dedup_key: existing }] : []
              };
            }
          };
        }
      }
    };
    assert.deepEqual(await deliverReply(env, request), {
      delivered: true, duplicate: true
    });
  }
});

test("successful Twitch acknowledgement triggers exactly one sent marker afterwards without writing to MICHANBOT_TOKENS", async () => {
  const oldFetch = globalThis.fetch;
  const actions = [];
  globalThis.fetch = async (url, options) => {
    actions.push({ type: "fetch", url: String(url), options });
    return Response.json({ data: [{ is_sent: true, message_id: "twitch-new-id" }] });
  };
  try {
    const before = Date.now();
    const env = {
      ...identityEnv,
      TWITCH_CLIENT_ID: "client-id",
      MICHANBOT_TOKENS: {
        async get(key, type) {
          actions.push({ type: "kv_get", key, variant: type });
          return key === "bot_oauth"
            ? { access_token: "cached-token", expires_at: Date.now() + 3600000 }
            : null;
        },
        async put() {
          throw new Error("MICHANBOT_TOKENS must never be written for deduplication");
        }
      },
      TWITCH_REMINDERS_DB: {
        prepare(sql) {
          let bound = [];
          return {
            bind(...args) { bound = args; return this; },
            async run() {
              if (sql.includes("INSERT")) {
                actions.push({ type: "d1_insert", key: bound[0], expiresAt: bound[1] });
              }
              return { meta: { changes: 1 } };
            },
            async all() {
              actions.push({ type: "d1_select", keys: bound.slice(0, 2) });
              return { results: [] };
            }
          };
        }
      }
    };
    const result = await deliverReply(env, request);
    assert.deepEqual(result, {
      delivered: true, duplicate: false, twitchMessageId: "twitch-new-id"
    });
    assert.deepEqual(actions.map(x => x.type), ["d1_select", "kv_get", "fetch", "d1_insert"]);
    assert.deepEqual(actions[0].keys, ["sent:twitch:100000001:m123", "sent:m123"]);
    assert.equal(actions[1].key, "bot_oauth");
    assert.equal(actions[1].variant, "json");
    const transport = actions[2];
    assert.equal(transport.url, "https://api.twitch.tv/helix/chat/messages");
    assert.equal(transport.options.method, "POST");
    assert.equal(transport.options.headers.Authorization, "Bearer cached-token");
    assert.equal(transport.options.headers["Client-Id"], "client-id");
    assert.deepEqual(JSON.parse(transport.options.body), {
      broadcaster_id: "100000001",
      sender_id: "200000002",
      message: "@viewer_1 Hello!"
    });
    assert.equal(actions[3].key, "sent:twitch:100000001:m123");
    assert.ok(actions[3].expiresAt >= before + 604800 * 1000);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test("Twitch rejecting is_sent does not write sent marker", async () => {
  const oldFetch = globalThis.fetch;
  const actions = [];
  globalThis.fetch = async () => Response.json({
    data: [{ is_sent: false, drop_reason: { code: "test_drop" } }]
  });
  try {
    const env = {
      ...identityEnv,
      TWITCH_CLIENT_ID: "client-id",
      MICHANBOT_TOKENS: {
        async get(key) {
          return key === "bot_oauth"
            ? { access_token: "cached", expires_at: Date.now() + 3600000 }
            : null;
        }
      },
      TWITCH_REMINDERS_DB: {
        prepare(sql) {
          return {
            bind() { return this; },
            async run() {
              if (sql.includes("INSERT")) actions.push("sent");
              return { meta: { changes: 1 } };
            },
            async all() { return { results: [] }; }
          };
        }
      }
    };
    await assert.rejects(deliverReply(env, request), error => {
      assert.match(error.message, /Twitch chat delivery failed: HTTP 200 \(test_drop\)/);
      assert.equal(error.status, 200);
      return true;
    });
    assert.deepEqual(actions, []);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test("failed D1 duplicate reads prevent HTTP send", async () => {
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("must not contact Twitch"); };
  try {
    const env = {
      ...identityEnv,
      TWITCH_REMINDERS_DB: {
        prepare() {
          return {
            bind() { return this; },
            async run() { return { meta: { changes: 1 } }; },
            async all() { throw new Error("D1 unavailable"); }
          };
        }
      }
    };
    await assert.rejects(deliverReply(env, request), /D1 unavailable/);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test("invalid requests and missing D1 binding fail before API delivery", async () => {
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("must not contact Twitch"); };
  try {
    await assert.rejects(deliverReply(identityEnv, { ...request, channelId: "other" }), /Invalid Twitch delivery request/);
    await assert.rejects(deliverReply(identityEnv, request), /TWITCH_REMINDERS_DB binding unavailable/);
  } finally {
    globalThis.fetch = oldFetch;
  }
});
