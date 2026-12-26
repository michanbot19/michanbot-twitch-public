import test from "node:test";
import assert from "node:assert/strict";
import { identity, identityEnv } from "./support/twitch-identity.js";
import {
  getTwitchHelixHeaders,
  postTwitchChatMessage
} from "../src/twitch/helix.ts";
import { sendTwitchChatMessage } from "../src/delivery/twitch.ts";
import { deliverIfLive, getStreamStatus } from "../src/reminders/twitch.ts";

function env() {
  return {
    ...identityEnv,
    TWITCH_CLIENT_ID: "test-client",
    MICHANBOT_TOKENS: {
      async get(key, kind) {
        assert.equal(key, "bot_oauth");
        assert.equal(kind, "json");
        return { access_token: "cached-token", expires_at: Date.now() + 3600000 };
      }
    }
  };
}

test("shared Helix headers preserve cached bot token, client ID and configuration checks", async () => {
  assert.deepEqual(await getTwitchHelixHeaders(env(), "no bot token"), {
    Authorization: "Bearer cached-token",
    "Client-Id": "test-client"
  });
  await assert.rejects(
    getTwitchHelixHeaders({
      MICHANBOT_TOKENS: { async get() { throw new Error("must not access KV"); } }
    }, "no bot token"),
    /TWITCH_CLIENT_ID is missing or empty/
  );
});

test("shared Helix request preserves exact sender, channel, headers, timeout and message", async () => {
  const original = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url: String(url), options });
    return Response.json({ data: [{ is_sent: true, message_id: "new-id" }] });
  };
  try {
    const headers = await getTwitchHelixHeaders(env(), "no bot token");
    const result = await postTwitchChatMessage(headers, "test text", 15000, identity);
    assert.equal(result.status, 200);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, "https://api.twitch.tv/helix/chat/messages");
    assert.equal(requests[0].options.method, "POST");
    assert.deepEqual(requests[0].options.headers, {
      Authorization: "Bearer cached-token",
      "Client-Id": "test-client",
      "Content-Type": "application/json"
    });
    assert.deepEqual(JSON.parse(requests[0].options.body), {
      broadcaster_id: "100000001",
      sender_id: "200000002",
      message: "test text"
    });
    assert.ok(requests[0].options.signal instanceof AbortSignal);
  } finally {
    globalThis.fetch = original;
  }
});

test("reply transport still prefixes a mention and preserves Twitch message ID", async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push(JSON.parse(options.body).message);
    return Response.json({ data: [{ is_sent: true, message_id: "reply-123" }] });
  };
  try {
    const result = await sendTwitchChatMessage(env(), {
      platform: "twitch", channelId: "100000001", messageId: "m1",
      username: "viewer", text: "hello"
    });
    assert.deepEqual(calls, ["@viewer hello"]);
    assert.equal(result.data[0].message_id, "reply-123");
  } finally {
    globalThis.fetch = original;
  }
});

test("reminder transport keeps stream-status recheck and unprefixed message", async () => {
  const original = globalThis.fetch;
  const requests = [];
  const startedAt = "2026-11-19T00:00:00.000Z";
  globalThis.fetch = async (url, options) => {
    requests.push({ url: String(url), options });
    if (String(url).includes("/helix/streams")) {
      return Response.json({ data: [{
        id: "stream-1", type: "live", user_id: "100000001", started_at: startedAt
      }] });
    }
    return Response.json({ data: [{ is_sent: true, message_id: "reminder-123" }] });
  };
  try {
    const current = await getStreamStatus(env());
    assert.deepEqual(current, {
      online: true, streamId: "stream-1", startedAt
    });
    const result = await deliverIfLive(env(), current, "พักสายตากันนะคะ");
    assert.deepEqual(result, { delivered: true, twitchMessageId: "reminder-123" });
    assert.equal(requests.filter(r => r.url.includes("/helix/streams")).length, 2);
    const chat = requests.filter(r => r.url.includes("/helix/chat/messages"));
    assert.equal(chat.length, 1);
    assert.deepEqual(JSON.parse(chat[0].options.body), {
      broadcaster_id: "100000001",
      sender_id: "200000002",
      message: "พักสายตากันนะคะ"
    });
    assert.equal(chat[0].options.headers.Authorization, "Bearer cached-token");
  } finally {
    globalThis.fetch = original;
  }
});

test("reply transport preserves detailed Twitch rejection diagnostics", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => Response.json({
    data: [{ is_sent: false, drop_reason: { code: "rate_limited", message: "try later" } }]
  });
  try {
    await assert.rejects(
      sendTwitchChatMessage(env(), {
        platform: "twitch", channelId: "100000001", messageId: "m1",
        username: "viewer", text: "hello"
      }),
      error => {
        assert.match(error.message, /Twitch chat delivery failed: HTTP 200 \(rate_limited\)/);
        assert.equal(error.status, 200);
        return true;
      }
    );
  } finally {
    globalThis.fetch = original;
  }
});

test("reminder transport preserves generic Twitch rejection and never reports delivered", async () => {
  const original = globalThis.fetch;
  const startedAt = "2026-11-19T00:00:00.000Z";
  globalThis.fetch = async url => String(url).includes("/helix/streams")
    ? Response.json({ data: [{ id: "s1", type: "live", user_id: "100000001", started_at: startedAt }] })
    : Response.json({ data: [{ is_sent: false, drop_reason: { code: "rate_limited" } }] });
  try {
    await assert.rejects(
      deliverIfLive(env(), { online: true, streamId: "s1", startedAt }, "พักสายตา"),
      /Twitch rejected the reminder\./
    );
  } finally {
    globalThis.fetch = original;
  }
});
