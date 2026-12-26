import test from "node:test";
import assert from "node:assert/strict";
import { configKv, identityEnv } from "./support/twitch-identity.js";
import { getTwitchChatInstructions } from "../src/stream-context.ts";

const env = {
  ...identityEnv,
  TWITCH_CONFIG: configKv("ExampleBot is an AI bot. ExampleStreamer is the human streamer and owns the art channel.")
};

test("verified live Twitch status reaches Brain's platform instruction RPC", async () => {
  let calls = 0;
  const result = await getTwitchChatInstructions(env, async () => {
    calls++;
    return { online: true, streamId: "stream1", startedAt: "2026-11-20T08:00:00Z" };
  });
  assert.equal(calls, 1);
  assert.match(result, /Twitch reports the stream is live/);
  assert.match(result, /ExampleBot is an AI bot/);
  assert.match(result, /You are the bot @example_bot/);
});

test("verified offline status is separate from known channel/profile facts", async () => {
  const result = await getTwitchChatInstructions(env, async () => ({
    online: false, streamId: null, startedAt: null
  }));
  assert.match(result, /Twitch reports the stream is offline/);
  assert.match(result, /owns @example_streamer/);
  assert.match(result, /ExampleStreamer is the human streamer/);
});

test("Twitch status lookup error falls back to UNKNOWN, not offline or a failed chat reply", async () => {
  const logs = [];
  const text = await getTwitchChatInstructions(env, async () => {
    throw new Error("my-secret-and-viewer-message");
  }, { warn(message) { logs.push(message); } });
  assert.match(text, /Live status is unknown/);
  assert.doesNotMatch(text, /stream is offline/);
  assert.equal(logs.length, 1);
  assert.ok(!logs[0].includes("my-secret-and-viewer-message"));
  assert.equal(JSON.parse(logs[0]).event, "chat_live_status_unavailable");
});

test("malformed status also stays UNKNOWN and never claims an offline event", async () => {
  const result = await getTwitchChatInstructions(env, async () => ({}), { warn() {} });
  assert.match(result, /Live status is unknown/);
  assert.doesNotMatch(result, /stream is offline/);
});

test("missing Twitch persona fails before any Twitch API lookup", async () => {
  let requested = false;
  await assert.rejects(getTwitchChatInstructions({}, async () => {
    requested = true;
    return { online: true };
  }), /TWITCH_CONFIG KV binding is missing/);
  assert.equal(requested, false);
});


