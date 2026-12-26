import test from "node:test";
import assert from "node:assert/strict";
import { configKv, identity, identityEnv } from "./support/twitch-identity.js";
import {
  getTwitchInstructions,
  loadTwitchEmotes,
  MAX_PLATFORM_INSTRUCTIONS_LENGTH,
  TWITCH_EMOTES_KEY,
  TWITCH_INSTRUCTIONS_KEY
} from "../src/platform-instructions.ts";
import { matchEmotesInMessage, formatSupplementaryEmoteContext } from "../src/emotes.ts";
import { twitchEventToMessage } from "../src/eventsub/normalize.ts";
import { enqueueTwitchMessage } from "../src/eventsub/queue.ts";

const sampleEmotes = Object.freeze({
  sampleCheer: "Enthusiastically cheering with pom-poms; used to encourage, motivate, or celebrate someone's efforts.",
  sampleLove: "Expressing affection with hearts; used to show love, appreciation, gratitude, or adoration.",
  sampleLoading: "Mentally buffering with a loading spinner; used to express confusion, hesitation, or processing information.",
  samplePatpat: "Giving gentle head pats to someone; used to offer affection, comfort, reassurance, or encouragement.",
  samplePlease: "Pleading with big puppy eyes; used to make cute requests, beg, or seek sympathy.",
  sampleDance: "Dancing happily; used to express excitement, celebration, enjoyment, or positive vibes.",
  sampleHihi: "Smiling and giggling playfully; used as a cute, friendly way to say hi or hello.",
  samplePopcat: "Making a playful popping mouth expression; used for silly reactions, amusement, or playful excitement.",
  sampleBongo: "Rhythmically tapping a desk like Bongo Cat; used to enjoy music, express excitement, or play along.",
  sampleNote: "Writing notes attentively; used to acknowledge information, take notes, or follow along with chat."
});

test("missing Twitch instructions fail with a concrete setup command", async () => {
  await assert.rejects(getTwitchInstructions({ ...identityEnv }), /TWITCH_CONFIG KV binding is missing/);
  await assert.rejects(
    getTwitchInstructions({ ...identityEnv, TWITCH_CONFIG: configKv(null) }),
    /wrangler kv key put "instructions" --binding=TWITCH_CONFIG/
  );
  await assert.rejects(
    getTwitchInstructions({ ...identityEnv, TWITCH_CONFIG: configKv("   ") }),
    /KV key "instructions" is empty/
  );
});

test("Twitch instructions are read from the adapter-owned KV key only", async () => {
  const keys = [];
  const env = {
    ...identityEnv,
    TWITCH_CONFIG: {
      async get(key) {
        keys.push(key);
        return key === TWITCH_INSTRUCTIONS_KEY ? "Be friendly." : null;
      }
    }
  };
  await getTwitchInstructions(env);
  assert.deepEqual(keys, [TWITCH_INSTRUCTIONS_KEY]);
  assert.equal(TWITCH_INSTRUCTIONS_KEY, "instructions");
  assert.equal(TWITCH_EMOTES_KEY, "emotes");
});

test("Twitch policy never assumes stream is live unless explicitly verified", async () => {
  const env = { ...identityEnv, TWITCH_CONFIG: configKv("Be friendly in ExampleStreamer's community.") };
  const ordinary = await getTwitchInstructions(env);
  assert.match(ordinary, /Live status is unknown/);
  assert.doesNotMatch(ordinary, /reports the stream is live/);
  const verified = await getTwitchInstructions(env, "live");
  assert.match(verified, /Twitch reports the stream is live/);
  assert.match(verified, /cannot see or hear the stream/);
  assert.doesNotMatch(verified, /Live status is unknown/);
  const offline = await getTwitchInstructions(env, "offline");
  assert.match(offline, /Twitch reports the stream is offline/);
  assert.doesNotMatch(offline, /Live status is unknown/);
});

test("platform instructions are never silently replaced with a default or truncated", async () => {
  const env = { ...identityEnv, TWITCH_CONFIG: configKv("x".repeat(MAX_PLATFORM_INSTRUCTIONS_LENGTH - 10)) };
  await assert.rejects(getTwitchInstructions(env), /too long .*including the adapter context/);
});

test("Twitch supplies the channel owner's identity distinctly from the bot", async () => {
  const env = {
    ...identityEnv,
    TWITCH_CONFIG: configKv("The streamer ExampleStreamer hosts cozy community streams and uses they/them pronouns.")
  };
  const prompt = await getTwitchInstructions(env);
  assert.ok(prompt.startsWith("The streamer ExampleStreamer hosts cozy community streams"));
  assert.match(prompt, /TWITCH CONTEXT FROM THE ADAPTER:/);
  assert.match(prompt, /You are the bot @example_bot/);
  assert.match(prompt, /separate person who owns @example_streamer/);
});

test("KV instructions are passed through verbatim, including Thai text", async () => {
  const text = [
    "The streamer is ExampleStreamer, who owns @example_streamer, and hosts cozy evening streams.",
    "ในแชทภาษาไทย เรียกสตรีมเมอร์ว่า คุณสตรีมเมอร์ และตอบกลับอย่างเป็นกันเอง",
    "ExampleBot is a separate AI bot; never impersonate ExampleStreamer."
  ].join("\n");
  const instructions = await getTwitchInstructions({ ...identityEnv, TWITCH_CONFIG: configKv(`  ${text}\n`) });
  assert.ok(instructions.startsWith(text));
  assert.match(instructions, /ในแชทภาษาไทย เรียกสตรีมเมอร์ว่า คุณสตรีมเมอร์/);
});

test("per-message emote matching resolves only emotes present in the message and ignores unknown emotes", () => {
  const matched = matchEmotesInMessage(sampleEmotes, [
    "@example_bot sampleCheer UnknownGlobalEmote samplePatpat"
  ]);
  assert.deepEqual(matched, {
    sampleCheer: sampleEmotes.sampleCheer,
    samplePatpat: sampleEmotes.samplePatpat
  });
  const supplementary = formatSupplementaryEmoteContext(matched);
  assert.ok(supplementary);
  assert.match(supplementary, /Recognized Twitch emotes used in this message:/);
  assert.ok(supplementary.includes(`- sampleCheer: ${sampleEmotes.sampleCheer}`));
  assert.ok(supplementary.includes(`- samplePatpat: ${sampleEmotes.samplePatpat}`));
  assert.ok(!supplementary.includes("sampleLove"));
  assert.ok(!supplementary.includes("UnknownGlobalEmote"));
  assert.match(supplementary, /Do not guess meanings for any unlisted emotes/);

  // Message with only unknown emotes produces no supplementary context and does not break
  const unknownOnly = matchEmotesInMessage(sampleEmotes, ["@example_bot Kappa PogChamp"]);
  assert.deepEqual(unknownOnly, {});
  assert.equal(formatSupplementaryEmoteContext(unknownOnly), null);
});

test("enqueueTwitchMessage attaches supplementaryContext only when a recognized emote exists and never breaks on unknown emotes", async () => {
  const jobs = [];
  const makeTestEnv = (emotesValue = JSON.stringify(sampleEmotes)) => ({
    ...identityEnv,
    TWITCH_CONFIG: configKv("Be cute.", emotesValue),
    TWITCH_REMINDERS_DB: {
      prepare() {
        return {
          bind() { return this; },
          async run() { return { meta: { changes: 1 } }; },
          async all() { return { results: [] }; }
        };
      }
    },
    MICHANBOT_QUEUE: {
      async send(job) { jobs.push(job); }
    }
  });

  // 1. Mention with recognized emote + unknown emote -> attaches only recognized emote meaning
  const withKnownEmote = twitchEventToMessage({
    broadcaster_user_id: identity.broadcasterId,
    chatter_user_id: "100",
    chatter_user_login: "viewer_a",
    message_id: "m-known",
    message: { text: "@example_bot sampleHihi UnknownEmote123" }
  }, identity);
  await enqueueTwitchMessage(makeTestEnv(), withKnownEmote);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].message.text, "@example_bot sampleHihi UnknownEmote123");
  assert.match(jobs[0].message.supplementaryContext, /- sampleHihi: Smiling and giggling playfully/);
  assert.doesNotMatch(jobs[0].message.supplementaryContext, /sampleCheer/);
  assert.doesNotMatch(jobs[0].message.supplementaryContext, /UnknownEmote123/);

  // 2. Mention with only unknown emotes -> no supplementaryContext attached, succeeds cleanly
  const withUnknownEmote = twitchEventToMessage({
    broadcaster_user_id: identity.broadcasterId,
    chatter_user_id: "101",
    chatter_user_login: "viewer_b",
    message_id: "m-unknown",
    message: { text: "@example_bot SomeRandomEmote" }
  }, identity);
  await enqueueTwitchMessage(makeTestEnv(), withUnknownEmote);
  assert.equal(jobs.length, 2);
  assert.equal(jobs[1].message.supplementaryContext, undefined);
});

test("absent or empty emotes KV key returns empty glossary cleanly", async () => {
  assert.deepEqual(await loadTwitchEmotes({ TWITCH_CONFIG: configKv("Be cute.", null) }), {});
  assert.deepEqual(await loadTwitchEmotes({ TWITCH_CONFIG: configKv("Be cute.", "   ") }), {});
  assert.deepEqual(await loadTwitchEmotes({ TWITCH_CONFIG: configKv("Be cute.", "{}") }), {});
});

test("malformed emotes JSON or invalid emote entries fail in loadTwitchEmotes while getTwitchInstructions remains online", async () => {
  await assert.rejects(
    loadTwitchEmotes({ TWITCH_CONFIG: configKv("Be cute.", "{not-json") }),
    /Twitch emotes configuration is invalid JSON in KV key "emotes"/
  );
  await assert.rejects(
    loadTwitchEmotes({ TWITCH_CONFIG: configKv("Be cute.", "[\"sampleCheer\"]") }),
    /must be a JSON object mapping emote codes to meanings/
  );
  await assert.rejects(
    loadTwitchEmotes({
      TWITCH_CONFIG: configKv("Be cute.", JSON.stringify({ "bad code!": "meaning" }))
    }),
    /contains an invalid emote code/
  );
  await assert.rejects(
    loadTwitchEmotes({
      TWITCH_CONFIG: configKv("Be cute.", JSON.stringify({ sampleCheer: "   " }))
    }),
    /contains an invalid meaning for "sampleCheer"/
  );
  // Multiline meanings are normalized to single-line rather than failing
  assert.deepEqual(
    await loadTwitchEmotes({
      TWITCH_CONFIG: configKv("Be cute.", JSON.stringify({ sampleCheer: "line 1\nline 2" }))
    }),
    { sampleCheer: "line 1 line 2" }
  );
  // GET / health check (getTwitchInstructions) stays healthy even if emotes KV is broken
  const prompt = await getTwitchInstructions({
    ...identityEnv,
    TWITCH_CONFIG: configKv("Be cute.", "{not-json")
  });
  assert.match(prompt, /Be cute\./);
});

test("MODULE_EMOTES=disabled completely bypasses the emotes module and KV lookup", async () => {
  const keys = [];
  const env = {
    ...identityEnv,
    MODULE_EMOTES: "disabled",
    TWITCH_CONFIG: {
      async get(key) {
        keys.push(key);
        if (key === TWITCH_INSTRUCTIONS_KEY) return "Be cute.";
        return "{invalid-json-that-must-not-be-read";
      }
    }
  };
  const prompt = await getTwitchInstructions(env);
  assert.deepEqual(keys, [TWITCH_INSTRUCTIONS_KEY]);
  assert.doesNotMatch(prompt, /KNOWN TWITCH EMOTE MEANINGS/);
});



