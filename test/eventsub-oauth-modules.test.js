import test from "node:test";
import assert from "node:assert/strict";
import { identity, identityEnv } from "./support/twitch-identity.js";
import { createHmac } from "node:crypto";
import * as eventsub from "../src/eventsub.ts";
import { twitchEventToMessage } from "../src/eventsub/normalize.ts";
import { verifyTwitchSignature } from "../src/eventsub/signature.ts";
import { handleTwitchWebhook } from "../src/eventsub/webhook.ts";
import { enqueueTwitchMessage } from "../src/eventsub/queue.ts";
import * as oauth from "../src/oauth.ts";
import { getBotAccessToken } from "../src/oauth/token.ts";
import { startOAuth, finishOAuth } from "../src/oauth/handlers.ts";

test("feature facades retain exact original function identity", () => {
  assert.strictEqual(eventsub.twitchEventToMessage, twitchEventToMessage);
  assert.strictEqual(eventsub.verifyTwitchSignature, verifyTwitchSignature);
  assert.strictEqual(eventsub.handleTwitchWebhook, handleTwitchWebhook);
  assert.strictEqual(oauth.getBotAccessToken, getBotAccessToken);
  assert.strictEqual(oauth.startOAuth, startOAuth);
  assert.strictEqual(oauth.finishOAuth, finishOAuth);
});

test("normalizer preserves shared-chat source, reply parent and emote-free language", () => {
  const message = twitchEventToMessage({
    broadcaster_user_id: "100000001",
    source_broadcaster_user_id: "777",
    source_broadcaster_user_login: "friend",
    chatter_user_id: "222",
    chatter_user_login: "viewer",
    message_id: "m1",
    message: { text: "สวัสดี Kappa", fragments: [
      { type: "text", text: "สวัสดี " },
      { type: "emote", text: "Kappa" }
    ] },
    reply: {
      parent_message_id: "parent1", parent_message_body: "hello",
      parent_user_id: "333", parent_user_login: "other"
    }
  }, identity);
  assert.equal(message.languageText, "สวัสดี ");
  assert.equal(message.text, "สวัสดี Kappa");
  assert.equal(message.sharedChat, true);
  assert.equal(message.sourceChannelLogin, "friend");
  assert.equal(message.reply.parentMessageId, "parent1");
  assert.equal(message.reply.parentUsername, "other");
  assert.equal(message.reply.threadUserId, undefined);
  assert.equal(message.reply.threadUsername, undefined);
  assert.deepEqual(message.context, []);
});

test("normalizer preserves multi-participant thread starter metadata and drops blank reply bodies", () => {
  const message = twitchEventToMessage({
    broadcaster_user_id: "100000001",
    chatter_user_id: "303",
    chatter_user_login: "viewer_c",
    message_id: "m-thread-1",
    message: { text: "@example_bot 5555" },
    reply: {
      parent_message_id: "parent-bot-1",
      parent_message_body: "  @viewer_a Welcome back!  ",
      parent_user_id: "200000002",
      parent_user_login: "example_bot",
      thread_message_id: "root-1",
      thread_user_id: "101",
      thread_user_login: "viewer_a",
      thread_user_name: "Viewer_A"
    }
  }, identity);

  assert.equal(message.username, "viewer_c");
  assert.equal(message.reply.parentMessageId, "parent-bot-1");
  assert.equal(message.reply.parentMessageText, "@viewer_a Welcome back!");
  assert.equal(message.reply.parentUserId, "200000002");
  assert.equal(message.reply.parentUsername, "example_bot");
  assert.equal(message.reply.threadMessageId, "root-1");
  assert.equal(message.reply.threadUserId, "101");
  assert.equal(message.reply.threadUsername, "viewer_a");

  const blankReply = twitchEventToMessage({
    broadcaster_user_id: "100000001",
    chatter_user_id: "303",
    chatter_user_login: "viewer_c",
    message_id: "m-blank-reply",
    message: { text: "@example_bot hi" },
    reply: {
      parent_message_id: "p-empty",
      parent_message_body: "   ",
      parent_user_id: "200000002",
      parent_user_login: "example_bot"
    }
  }, identity);
  assert.equal(blankReply.reply, null);
});

test("HMAC rejects a tampered body before any queue interactions", async () => {
  const raw = '{"hello":"world"}';
  const timestamp = new Date().toISOString();
  const id = "signed-message";
  const signature = "sha256=" + createHmac("sha256", "example-secret")
    .update(id + timestamp + raw).digest("hex");
  const request = new Request("https://example.test/twitch", { method: "POST",
    headers: {
      "Twitch-Eventsub-Message-Id": id,
      "Twitch-Eventsub-Message-Timestamp": timestamp,
      "Twitch-Eventsub-Message-Signature": signature,
      "Twitch-Eventsub-Message-Type": "notification"
    },
    body: raw + " "
  });
  const env = {
    ...identityEnv,
    TWITCH_EVENTSUB_SECRET: "example-secret",
    MICHANBOT_TOKENS: { get() { throw new Error("unverified message reached KV"); } },
    MICHANBOT_QUEUE: { send() { throw new Error("unverified message reached queue"); } }
  };
  assert.equal(await verifyTwitchSignature(request, raw, env.TWITCH_EVENTSUB_SECRET), true);
  const response = await handleTwitchWebhook(request, env);
  assert.equal(response.status, 403);
});

test("queue module skips deduplication for ordinary chat and never touches MICHANBOT_TOKENS or D1", async () => {
  const input = twitchEventToMessage({
    broadcaster_user_id: "100000001",
    chatter_user_id: "222", chatter_user_login: "viewer",
    message_id: "m-ordinary", message: { text: "hello everyone" }
  }, identity);
  const queued = [];
  const env = {
    ...identityEnv,
    MICHANBOT_TOKENS: {
      async get() { throw new Error("must not read MICHANBOT_TOKENS on enqueue"); },
      async put() { throw new Error("must not write MICHANBOT_TOKENS on enqueue"); }
    },
    TWITCH_REMINDERS_DB: {
      prepare() { throw new Error("ordinary chat must not query D1 on enqueue"); }
    },
    MICHANBOT_QUEUE: { async send(payload) { queued.push(payload); } }
  };
  assert.equal((await enqueueTwitchMessage(env, input)).status, 200);
  assert.deepEqual(queued, [{ version: 1, message: input }]);
});

test("queue module deduplicates bot mentions in D1 with legacy and current keys and 1-hour expiry", async () => {
  const input = twitchEventToMessage({
    broadcaster_user_id: "100000001",
    chatter_user_id: "222", chatter_user_login: "viewer",
    message_id: "m2", message: { text: "@example_bot hello" }
  }, identity);
  const queued = [], writes = [], lookups = [];
  const before = Date.now();
  const env = {
    ...identityEnv,
    MICHANBOT_TOKENS: {
      async get() { throw new Error("must not read MICHANBOT_TOKENS on enqueue"); },
      async put() { throw new Error("must not write MICHANBOT_TOKENS on enqueue"); }
    },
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
    },
    MICHANBOT_QUEUE: { async send(payload) { queued.push(payload); } }
  };
  assert.equal((await enqueueTwitchMessage(env, input)).status, 200);
  assert.equal(lookups.length, 1);
  assert.deepEqual(lookups[0].slice(0, 2), ["enqueued:twitch:m2", "enqueued:m2"]);
  assert.deepEqual(queued, [{ version: 1, message: input }]);
  assert.equal(writes.length, 1);
  assert.equal(writes[0][0], "enqueued:twitch:m2");
  assert.ok(writes[0][1] >= before + 3600 * 1000);
});

test("legacy dedup key in D1 suppresses mention queue send and new marker", async () => {
  const input = twitchEventToMessage({
    broadcaster_user_id: "100000001", chatter_user_id: "222",
    chatter_user_login: "viewer", message_id: "m2", message: { text: "@example_bot hello" }
  }, identity);
  const env = {
    ...identityEnv,
    TWITCH_REMINDERS_DB: {
      prepare(sql) {
        let bound = [];
        return {
          bind(...args) { bound = args; return this; },
          async run() {
            if (sql.includes("INSERT")) throw new Error("duplicate must not write");
            return { meta: { changes: 1 } };
          },
          async all() {
            return {
              results: bound.slice(0, 2).includes("enqueued:m2") ? [{ dedup_key: "enqueued:m2" }] : []
            };
          }
        };
      }
    },
    MICHANBOT_QUEUE: { async send() { throw new Error("duplicate must not enqueue"); } }
  };
  assert.equal(await (await enqueueTwitchMessage(env, input)).text(), "OK");
});

test("OAuth handler consumes state and rejects the wrong bot without storing credentials", async () => {
  const original = globalThis.fetch;
  const calls = [], writes = [], deleted = [];
  globalThis.fetch = async url => {
    calls.push(String(url));
    if (String(url).endsWith("/token")) {
      return Response.json({ access_token: "token", refresh_token: "refresh", expires_in: 3600, scope: [] });
    }
    if (String(url).endsWith("/validate")) {
      return Response.json({ user_id: "other-id", login: "someone_else" });
    }
    throw new Error("unexpected URL");
  };
  try {
    const env = {
      ...identityEnv,
      TWITCH_CLIENT_ID: "client",
      TWITCH_CLIENT_SECRET: "secret",
      TWITCH_REDIRECT_URI: "https://example.test/oauth/callback",
      MICHANBOT_TOKENS: {
        async get(key) { assert.equal(key, "oauth_state:test-state"); return "1"; },
        async delete(key) { deleted.push(key); },
        async put(key) { writes.push(key); }
      }
    };
    const response = await finishOAuth(
      new URL("https://example.test/oauth/callback?code=code&state=test-state"), env);
    assert.equal(response.status, 403);
    assert.deepEqual(calls, ["https://id.twitch.tv/oauth2/token", "https://id.twitch.tv/oauth2/validate"]);
    assert.deepEqual(deleted, ["oauth_state:test-state"]);
    assert.deepEqual(writes, []);
  } finally {
    globalThis.fetch = original;
  }
});
