import test from "node:test";
import assert from "node:assert/strict";
import { identity, identityEnv } from "./support/twitch-identity.js";
import { readFileSync } from "node:fs";
import { CONFIG } from "../src/config.ts";
import { twitchEventToMessage } from "../src/eventsub/normalize.ts";
import { enqueueTwitchMessage } from "../src/eventsub/queue.ts";
import { deliverySentKey, markDeliverySent } from "../src/delivery/dedup.ts";

function validEvent(overrides = {}) {
  return {
    broadcaster_user_id: identity.broadcasterId,
    chatter_user_id: "viewer-id",
    chatter_user_login: "viewer_name",
    message_id: "event-id",
    message: { text: "Hello, chat!" },
    ...overrides
  };
}

test("EventSub normalization rejects nonobject or malformed required JSON fields", () => {
  for (const input of [
    undefined,
    null,
    false,
    42,
    "not an object",
    [],
    {},
    validEvent({ broadcaster_user_id: "different-channel" }),
    validEvent({ chatter_user_id: identity.botId }),
    validEvent({ chatter_user_id: 42 }),
    validEvent({ chatter_user_login: 24 }),
    validEvent({ chatter_user_login: "bad viewer" }),
    validEvent({ message_id: 314 }),
    validEvent({ message_id: "" }),
    validEvent({ message: null }),
    validEvent({ message: { text: 3 } }),
    validEvent({ message: { text: "   " } })
  ]) {
    assert.equal(twitchEventToMessage(input, identity), null, JSON.stringify(input));
  }
});

test("EventSub normalized fields remain typed strings for valid messages", () => {
  const output = twitchEventToMessage(validEvent({
    broadcaster_user_login: "example_streamer",
    source_broadcaster_user_id: "other-channel-id",
    source_broadcaster_user_login: "other_channel",
    source_message_id: "shared-event-id",
    message: {
      text: "สวัสดี Kappa",
      fragments: [
        { type: "text", text: "สวัสดี " },
        { type: "emote", text: "Kappa" }
      ]
    },
    reply: {
      parent_message_id: "parent-id",
      parent_message_body: "A reply",
      parent_user_id: "parent-user",
      parent_user_login: "someone"
    }
  }), identity);
  assert.ok(output);
  assert.equal(output.userId, "viewer-id");
  assert.equal(output.username, "viewer_name");
  assert.equal(output.messageId, "event-id");
  assert.equal(output.channelId, identity.broadcasterId);
  assert.equal(output.channelLogin, identity.broadcasterLogin);
  assert.equal(output.sourceChannelId, "other-channel-id");
  assert.equal(output.sourceChannelLogin, "other_channel");
  assert.equal(output.sourceMessageId, "shared-event-id");
  assert.equal(output.sharedChat, true);
  assert.equal(output.languageText, "สวัสดี ");
  assert.equal(output.text, "สวัสดี Kappa");
  assert.equal(output.reply.parentMessageId, "parent-id");
  assert.deepEqual(output.context, []);
});

test("malformed optional Shared Chat metadata falls back to valid channel strings", () => {
  const output = twitchEventToMessage(validEvent({
    source_broadcaster_user_id: 999,
    source_broadcaster_user_login: { login: "bad" },
    source_message_id: 123,
    broadcaster_user_login: null,
    message: { text: "Hi", fragments: [{ type: "text", text: "Hi" }, null, 7] }
  }), identity);
  assert.ok(output);
  assert.equal(output.sourceChannelId, identity.broadcasterId);
  assert.equal(output.sourceChannelLogin, identity.broadcasterLogin);
  assert.equal(output.sourceMessageId, "event-id");
  assert.equal(output.sharedChat, false);
  assert.equal(output.languageText, "Hi");
});

test("delivery marker policy is seven days and matches the actual D1 write", async () => {
  assert.equal(CONFIG.deliveryDeduplicationSeconds, 7 * 24 * 60 * 60);
  const writes = [];
  const before = Date.now();
  const request = {
    platform: "twitch",
    channelId: identity.broadcasterId,
    username: "viewer_name",
    messageId: "message-77",
    text: "Hello"
  };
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
          }
        };
      }
    }
  };
  await markDeliverySent(env, request);
  assert.equal(writes.length, 1);
  assert.equal(writes[0][0], deliverySentKey(request));
  assert.ok(writes[0][1] >= before + 604800 * 1000);
});

test("EventSub mention enqueue marker uses one-hour TTL in D1 and the existing Queue envelope", async () => {
  assert.equal(CONFIG.enqueueDeduplicationSeconds, 60 * 60);
  const input = twitchEventToMessage(validEvent({ message: { text: "@example_bot Hello, chat!" } }), identity);
  assert.ok(input);
  const writes = [];
  const jobs = [];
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
          async all() { return { results: [] }; }
        };
      }
    },
    MICHANBOT_QUEUE: {
      async send(body) { jobs.push(body); }
    }
  };
  const response = await enqueueTwitchMessage(env, input);
  assert.equal(response.status, 200);
  assert.deepEqual(jobs, [{ version: 1, message: input }]);
  assert.equal(writes.length, 1);
  assert.equal(writes[0][0], "enqueued:twitch:event-id");
  assert.ok(writes[0][1] >= before + 3600 * 1000);
});

test("the compiler excludes JavaScript while Node still runs separate JS tests", () => {
  const tsconfig = JSON.parse(readFileSync(new URL("../tsconfig.json", import.meta.url), "utf8"));
  assert.notEqual(tsconfig.compilerOptions.allowJs, true);
  assert.ok(tsconfig.include.includes("src/**/*.ts"));
});
