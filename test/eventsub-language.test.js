import test from "node:test";
import assert from "node:assert/strict";
import { identity } from "./support/twitch-identity.js";
import { twitchEventToMessage } from "../src/eventsub.ts";
import { enqueueTwitchMessage } from "../src/eventsub/queue.ts";
import { stripEmoteCodes } from "../src/emotes.ts";

function event(text, fragments) {
  return {
    broadcaster_user_id: "100000001",
    chatter_user_id: "123456",
    chatter_user_login: "testviewer",
    message_id: "test-message",
    message: { text, fragments }
  };
}

test("emote-only message is language-neutral", () => {
  const message = twitchEventToMessage(event("Kappa", [
    { type: "emote", text: "Kappa" }
  ]), identity);
  assert.equal(message.text, "Kappa");
  assert.equal(message.languageText, "");
});

test("mention plus emote leaves only the mention for language detection", () => {
  const message = twitchEventToMessage(event("@example_bot PogChamp", [
    { type: "mention", text: "@example_bot" },
    { type: "text", text: " " },
    { type: "emote", text: "PogChamp" }
  ]), identity);
  assert.equal(message.languageText, "@example_bot ");
  assert.equal(message.text, "@example_bot PogChamp");
});

test("mixed text and emotes preserve meaningful language", () => {
  const message = twitchEventToMessage(event("こんにちは Kappa", [
    { type: "text", text: "こんにちは " },
    { type: "emote", text: "Kappa" }
  ]), identity);
  assert.equal(message.languageText, "こんにちは ");
});

test("messages without fragments retain legacy detection", () => {
  const message = twitchEventToMessage(event("Hello", undefined), identity);
  assert.equal(message.languageText, "Hello");
});

test("stripEmoteCodes removes exact matched custom emote tokens without touching other words", () => {
  const matched = { sadcat: "sad cat", sampleWave: "waving" };
  assert.equal(stripEmoteCodes("@example_bot sadcat", matched).trim(), "@example_bot");
  assert.equal(stripEmoteCodes("สวัสดี sampleWave", matched).trim(), "สวัสดี");
  assert.equal(stripEmoteCodes("sadcatface", matched), "sadcatface");
});

test("enqueueTwitchMessage strips matched custom glossary emotes from languageText while keeping original text", async () => {
  const queued = [];
  const env = {
    TWITCH_BROADCASTER_ID: identity.broadcasterId,
    TWITCH_BROADCASTER_LOGIN: identity.broadcasterLogin,
    TWITCH_BOT_ID: identity.botId,
    TWITCH_BOT_LOGIN: identity.botLogin,
    MODULE_EMOTES: "kv",
    TWITCH_CONFIG: {
      async get(key) {
        return key === "emotes" ? JSON.stringify({ sadcat: "a crying cat emote" }) : null;
      }
    },
    TWITCH_REMINDERS_DB: {
      prepare() {
        return {
          bind() {
            return {
              async all() { return { results: [] }; },
              async run() { return { meta: { changes: 1 } }; }
            };
          },
          async run() { return { meta: { changes: 0 } }; }
        };
      }
    },
    MICHANBOT_QUEUE: {
      async send(job) { queued.push(job); }
    }
  };

  const input = twitchEventToMessage(event("@example_bot sadcat", undefined), identity);
  await enqueueTwitchMessage(env, input);

  assert.equal(queued.length, 1);
  assert.equal(queued[0].message.text, "@example_bot sadcat");
  assert.equal(queued[0].message.languageText.trim(), "@example_bot");
  assert.match(queued[0].message.supplementaryContext, /sadcat: a crying cat emote/);
});
