import test from "node:test";
import assert from "node:assert/strict";
import { identity } from "./support/twitch-identity.js";
import { createHmac } from "node:crypto";
import {
  twitchEventToMessage,
  verifyTwitchSignature,
  handleTwitchWebhook
} from "../src/eventsub.ts";

function event(overrides = {}) {
  return {
    broadcaster_user_id: "100000001",
    chatter_user_id: "123",
    chatter_user_login: "viewer_123",
    message_id: "m1",
    message: { text: "hello" },
    ...overrides
  };
}

test("maps ordinary chat into a normalized queue message", () => {
  const result = twitchEventToMessage(event(), identity);
  assert.equal(result.platform, "twitch");
  assert.equal(result.channelId, "100000001");
  assert.equal(result.channelLogin, "example_streamer");
  assert.equal(result.text, "hello");
  assert.equal(result.sharedChat, false);
  assert.equal(result.reply, null);
});

test("rejects bot messages, other broadcasters, and empty text", () => {
  assert.equal(twitchEventToMessage(event({ chatter_user_id: "200000002" }), identity), null);
  assert.equal(twitchEventToMessage(event({ broadcaster_user_id: "other" }), identity), null);
  assert.equal(twitchEventToMessage(event({ message: { text: "   " } }), identity), null);
});

test("preserves shared-chat origin and native reply target", () => {
  const result = twitchEventToMessage(event({
    source_broadcaster_user_id: "777",
    source_broadcaster_user_login: "otherchannel",
    reply: {
      parent_message_id: "parent1",
      parent_message_body: "こんにちは",
      parent_user_id: "888",
      parent_user_login: "someone"
    }
  }), identity);
  assert.equal(result.sharedChat, true);
  assert.equal(result.sourceChannelLogin, "otherchannel");
  assert.equal(result.channelLogin, "example_streamer", "Shared Chat origin must not replace the actual broadcaster");
  assert.equal(result.reply.parentMessageText, "こんにちは");
  assert.equal(result.reply.parentUsername, "someone");
});

test("invalid Twitch EventSub signature is rejected", async () => {
  const request = new Request("https://example.com/twitch", {
    headers: {
      "Twitch-Eventsub-Message-Id": "id",
      "Twitch-Eventsub-Message-Timestamp": new Date().toISOString(),
      "Twitch-Eventsub-Message-Signature": "sha256=bad"
    }
  });
  assert.equal(await verifyTwitchSignature(request, "{}", "secret"), false);
});

test("correct Twitch EventSub signature is accepted", async () => {
  const id = "message1";
  const timestamp = new Date().toISOString();
  const body = JSON.stringify({ hello: "world" });
  const signature = "sha256=" + createHmac("sha256", "test-secret")
    .update(id + timestamp + body).digest("hex");
  const request = new Request("https://example.com/twitch", {
    headers: {
      "Twitch-Eventsub-Message-Id": id,
      "Twitch-Eventsub-Message-Timestamp": timestamp,
      "Twitch-Eventsub-Message-Signature": signature
    }
  });
  assert.equal(await verifyTwitchSignature(request, body, "test-secret"), true);
});

test("stale EventSub timestamps are rejected", async () => {
  const request = new Request("https://example.com/twitch", {
    headers: {
      "Twitch-Eventsub-Message-Id": "id",
      "Twitch-Eventsub-Message-Timestamp": new Date(Date.now() - 11 * 60 * 1000).toISOString(),
      "Twitch-Eventsub-Message-Signature": "sha256=bad"
    }
  });
  assert.equal(await verifyTwitchSignature(request, "{}", "secret"), false);
});

test("unverified webhooks do not enqueue messages", async () => {
  const result = await handleTwitchWebhook(
    new Request("https://example.com/twitch", { method: "POST", body: "{}" }),
    { TWITCH_EVENTSUB_SECRET: "test-secret" }
  );
  assert.equal(result.status, 403);
});

test("GET webhook health responds without contacting Twitch", async () => {
  const result = await handleTwitchWebhook(
    new Request("https://example.com/twitch"),
    {}
  );
  assert.equal(result.status, 200);
});
