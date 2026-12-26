import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { configKv, identity, identityEnv } from "./support/twitch-identity.js";
import { getTwitchIdentity } from "../src/config/identity.ts";
import { parseJsonc } from "../scripts/check-fork-config.mjs";
import { twitchEventToMessage } from "../src/eventsub/normalize.ts";
import { postTwitchChatMessage } from "../src/twitch/helix.ts";
import { getTwitchInstructions } from "../src/platform-instructions.ts";
import { startOAuth } from "../src/oauth/handlers.ts";
import { enqueueTwitchMessage } from "../src/eventsub/queue.ts";

const alternate = {
  TWITCH_BROADCASTER_ID: "12345678",
  TWITCH_BROADCASTER_LOGIN: "other_channel",
  TWITCH_BOT_ID: "98765432",
  TWITCH_BOT_LOGIN: "friendlybot_"
};

test("local Wrangler identity validates cleanly when explicitly configured", () => {
  const wranglerUrl = new URL("../wrangler.jsonc", import.meta.url);
  if (!existsSync(wranglerUrl)) return;
  const wrangler = parseJsonc(readFileSync(wranglerUrl, "utf8"));
  const vars = wrangler.vars || {};
  const keys = ["TWITCH_BROADCASTER_ID", "TWITCH_BROADCASTER_LOGIN", "TWITCH_BOT_ID", "TWITCH_BOT_LOGIN"];
  if (!keys.every(key => typeof vars[key] === "string" && vars[key].trim() && !/^(?:replace|your[-_])/i.test(vars[key].trim()))) {
    return; // Wizard mode (/setup owns identity in KV)
  }
  const resolved = getTwitchIdentity(vars);
  assert.match(resolved.broadcasterId, /^[1-9][0-9]*$/);
  assert.match(resolved.botId, /^[1-9][0-9]*$/);
  assert.notEqual(resolved.broadcasterId, resolved.botId);
  assert.notEqual(resolved.broadcasterLogin, resolved.botLogin);
});

test("account identities require all four vars; no hard-coded fallbacks", () => {
  assert.deepEqual(getTwitchIdentity(identityEnv), identity);
  for (const key of Object.keys(identityEnv)) {
    const without = { ...identityEnv };
    delete without[key];
    assert.throws(() => getTwitchIdentity(without), error => {
      assert.match(error.message, new RegExp(key));
      assert.match(error.message, /wrangler.jsonc/);
      assert.ok(!error.message.includes("100000001"));
      return true;
    });
    assert.throws(() => getTwitchIdentity({ ...identityEnv, [key]: "  " }), /missing or invalid/);
  }
  assert.throws(() => getTwitchIdentity({
    ...identityEnv, TWITCH_BOT_ID: identity.broadcasterId
  }), /must identify separate Twitch accounts/);
  assert.throws(() => getTwitchIdentity({
    ...identityEnv, TWITCH_BROADCASTER_LOGIN: identity.botLogin
  }), /must identify separate Twitch accounts/);
});

test("account ID and login shapes are explicitly validated", () => {
  for (const value of ["0", "123a", 1234, "-1", "000", ""]) {
    assert.throws(() => getTwitchIdentity({ ...identityEnv, TWITCH_BOT_ID: value }), /TWITCH_BOT_ID is missing or invalid/);
  }
  for (const value of ["UPPERCASE", "bad login", "@bot", "a".repeat(26), 42, ""]) {
    assert.throws(() => getTwitchIdentity({ ...identityEnv, TWITCH_BOT_LOGIN: value }), /TWITCH_BOT_LOGIN is missing or invalid/);
  }
});

test("EventSub normalization uses configured broadcaster and excludes configured bot", () => {
  const account = getTwitchIdentity(alternate);
  const event = {
    broadcaster_user_id: account.broadcasterId,
    chatter_user_id: "11111",
    chatter_user_login: "some_viewer",
    message_id: "m1",
    message: { text: "hello" }
  };
  const result = twitchEventToMessage(event, account);
  assert.ok(result);
  assert.equal(result.channelId, "12345678");
  assert.equal(result.channelLogin, "other_channel");
  assert.equal(twitchEventToMessage({ ...event, chatter_user_id: account.botId }, account), null);
  assert.equal(twitchEventToMessage({ ...event, broadcaster_user_id: identity.broadcasterId }, account), null);
});

test("Helix sends configured account IDs instead of compiled account constants", async () => {
  const oldFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url: String(url), body: JSON.parse(options.body) });
    return Response.json({ data: [{ is_sent: true }] });
  };
  try {
    const account = getTwitchIdentity(alternate);
    const response = await postTwitchChatMessage({
      Authorization: "Bearer fake",
      "Client-Id": "fake-client"
    }, "hello", 15000, account);
    assert.equal(response.status, 200);
    assert.deepEqual(requests, [{
      url: "https://api.twitch.tv/helix/chat/messages",
      body: { broadcaster_id: "12345678", sender_id: "98765432", message: "hello" }
    }]);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test("trusted Twitch prompt uses configured bot/channel names", async () => {
  const result = await getTwitchInstructions({
    ...alternate, TWITCH_CONFIG: configKv("Test-only streamer profile.")
  });
  assert.match(result, /@friendlybot_/);
  assert.match(result, /@other_channel/);
  assert.doesNotMatch(result, /@example_bot/);
  assert.doesNotMatch(result, /@example_streamer/);
});

test("OAuth start rejects missing account configuration before writing state", async () => {
  let writes = 0;
  const store = { async put() { writes++; } };
  await assert.rejects(startOAuth({
    TWITCH_CLIENT_ID: "client",
    TWITCH_REDIRECT_URI: "https://example.test/oauth/callback",
    MICHANBOT_TOKENS: store
  }), /TWITCH_BROADCASTER_ID is missing or invalid/);
  assert.equal(writes, 0);
});

test("EventSub mention diagnostics recognize the configured bot login", async () => {
  const account = getTwitchIdentity(alternate);
  const base = {
    platform: "twitch",
    channelId: account.broadcasterId,
    channelLogin: account.broadcasterLogin,
    userId: "other-viewer",
    username: "viewer",
    messageId: "m1",
    text: "@FriendlyBot_ hi",
    languageText: "hi",
    sourceChannelId: account.broadcasterId,
    sourceChannelLogin: account.broadcasterLogin,
    sourceMessageId: "m1",
    sharedChat: false,
    reply: null,
    context: []
  };
  const oldLog = console.log;
  const records = [];
  console.log = (...args) => records.push(args);
  const env = {
    ...alternate,
    TWITCH_REMINDERS_DB: {
      prepare() {
        return {
          bind() { return this; },
          async run() { return { meta: { changes: 1 } }; },
          async all() { return { results: [] }; }
        };
      }
    },
    MICHANBOT_QUEUE: { async send() {} }
  };
  try {
    await enqueueTwitchMessage(env, base);
    assert.equal(records.at(-1)[1].mentionedBot, true);
    assert.equal(records.at(-1)[1].markerRecorded, true);
    await enqueueTwitchMessage(env, { ...base, messageId: "m2", text: "@example_bot hi" });
    assert.equal(records.at(-1)[1].mentionedBot, false);
    assert.equal(records.at(-1)[1].markerRecorded, false);
  } finally {
    console.log = oldLog;
  }
});
