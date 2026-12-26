import test from "node:test";
import assert from "node:assert/strict";
import { configKv, identity, identityEnv } from "./support/twitch-identity.js";
import {
  CONTEXT_CONTRACT_VERSION,
  buildTwitchEventContextEntries,
  buildTwitchPlatformInstructionsEntry,
  buildTwitchSupplementaryEmoteEntry
} from "../src/context-provider.ts";
import { getTwitchChatContextEntries, getTwitchChatInstructions } from "../src/stream-context.ts";
import { twitchEventToMessage, twitchRedemptionToMessage } from "../src/eventsub/normalize.ts";
import { enqueueTwitchMessage } from "../src/eventsub/queue.ts";
import { runReminderCheck } from "../src/reminders.ts";

test("getTwitchChatContextEntries matches legacy getTwitchChatInstructions content and attaches v1 metadata", async () => {
  const env = {
    ...identityEnv,
    TWITCH_CONFIG: configKv("ExampleBot is an AI bot in ExampleStreamer's art stream.")
  };

  for (const [label, statusFn, expectedStatus] of [
    ["live", async () => ({ online: true, streamId: "s1", startedAt: "2026-12-14T10:00:00Z" }), "live"],
    ["offline", async () => ({ online: false, streamId: null, startedAt: null }), "offline"],
    ["unknown", async () => { throw new Error("helix unavailable"); }, "unknown"]
  ]) {
    const legacy = await getTwitchChatInstructions(env, statusFn, { warn() {} });
    const entries = await getTwitchChatContextEntries(env, statusFn, { warn() {} });
    assert.equal(entries.length, 1, label);
    assert.equal(entries[0].version, CONTEXT_CONTRACT_VERSION);
    assert.equal(entries[0].source, "twitch");
    assert.equal(entries[0].type, "platform_instructions");
    assert.equal(entries[0].mechanism, "on_demand");
    assert.equal(entries[0].content, legacy, `content parity for ${label}`);
    assert.equal(entries[0].scope?.platform, "twitch");
    assert.equal(entries[0].scope?.channelId, identity.broadcasterId);
    assert.equal(entries[0].metadata?.streamStatus, expectedStatus);
    assert.ok(Number.isFinite(Date.parse(entries[0].observedAt)));
  }
});

test("EventSub normalization emits Twitch-owned platform_context entries for broadcaster and Shared Chat", () => {
  const shared = twitchEventToMessage({
    broadcaster_user_id: identity.broadcasterId,
    chatter_user_id: "200",
    chatter_user_login: "viewer_shared",
    message_id: "m-shared",
    source_broadcaster_user_id: "999",
    source_broadcaster_user_login: "friend_channel",
    message: { text: "@example_bot hello!" }
  }, identity);

  assert.ok(shared);
  assert.equal(shared.contextEntries?.length, 2);
  assert.deepEqual(shared.contextEntries.map(e => [e.source, e.type, e.metadata?.key]), [
    ["twitch", "platform_context", "broadcaster_channel"],
    ["twitch", "platform_context", "shared_chat"]
  ]);
  assert.match(shared.contextEntries[0].content, /@example_streamer/);
  assert.match(shared.contextEntries[1].content, /"friend_channel"/);

  const redemption = twitchRedemptionToMessage({
    id: "red-1",
    broadcaster_user_id: identity.broadcasterId,
    user_id: "201",
    user_login: "redeemer",
    reward: { id: "rw-1", title: "hihi" }
  }, { prompt: "Greet!", language: "auto" }, identity);

  assert.ok(redemption);
  assert.equal(redemption.contextEntries?.length, 1);
  assert.equal(redemption.contextEntries[0].metadata?.key, "broadcaster_channel");
});

test("enqueueTwitchMessage attaches v1 supplementary_context entry alongside legacy supplementaryContext when emotes match", async () => {
  const jobs = [];
  const env = {
    ...identityEnv,
    TWITCH_CONFIG: configKv("Be cute.", JSON.stringify({
      sampleHihi: "Smiling and giggling playfully."
    })),
    TWITCH_REMINDERS_DB: {
      prepare() {
        return {
          bind() { return this; },
          async run() { return { meta: { changes: 1 } }; },
          async all() { return { results: [] }; }
        };
      }
    },
    MICHANBOT_QUEUE: { async send(job) { jobs.push(job); } }
  };

  const msg = twitchEventToMessage({
    broadcaster_user_id: identity.broadcasterId,
    chatter_user_id: "100",
    chatter_user_login: "viewer_a",
    message_id: "m-emote",
    message: { text: "@example_bot sampleHihi" }
  }, identity);
  await enqueueTwitchMessage(env, msg);

  assert.equal(jobs.length, 1);
  const sent = jobs[0].message;
  assert.ok(sent.supplementaryContext);
  const suppEntry = sent.contextEntries.find(e => e.type === "supplementary_context");
  assert.ok(suppEntry);
  assert.equal(suppEntry.source, "twitch");
  assert.equal(suppEntry.content, sent.supplementaryContext);
  assert.equal(suppEntry.metadata?.key, "matched_emotes");
});

test("Twitch break reminders pass v1 platform_instructions contextEntry alongside legacy platformInstructions", async () => {
  const capturedInputs = [];
  const startedAt = new Date(Date.now() - (30 * 60 * 1000 + 1000)).toISOString();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const address = String(url);
    if (address.includes("/helix/streams")) {
      return Response.json({
        data: [{ id: "stream-ctx", user_id: identity.broadcasterId, type: "live", started_at: startedAt }]
      });
    }
    if (address.includes("/helix/chat/messages")) {
      return Response.json({ data: [{ is_sent: true }] });
    }
    throw new Error("unexpected URL");
  };

  try {
    const env = {
      ...identityEnv,
      TWITCH_CLIENT_ID: "test-client",
      TWITCH_CONFIG: configKv("Twitch reminder policy", null, {
        features: JSON.stringify({ reminders: { enabled: true } })
      }),
      MICHANBOT_TOKENS: {
        async get() { return { access_token: "cached", expires_at: Date.now() + 3600000 }; }
      },
      MICHANBOT_BRAIN: {
        async generateText(input) {
          capturedInputs.push(input);
          return { text: "ทุกคนมาพักสายตาและจิบน้ำกันหน่อยนะคะ", model: "test" };
        }
      },
      TWITCH_REMINDERS_DB: {
        prepare() {
          return {
            bind() { return this; },
            async run() { return { meta: { changes: 1 } }; },
            async all() { return { results: [] }; }
          };
        }
      }
    };

    const result = await runReminderCheck(env);
    assert.deepEqual(result, { delivered: true, slot: 1 });
    assert.equal(capturedInputs.length, 1);
    assert.equal(capturedInputs[0].platform, "twitch");
    assert.equal(capturedInputs[0].contextEntries?.length, 1);
    assert.equal(capturedInputs[0].contextEntries[0].source, "twitch");
    assert.equal(capturedInputs[0].contextEntries[0].type, "platform_instructions");
    assert.equal(capturedInputs[0].contextEntries[0].content, capturedInputs[0].platformInstructions);
    assert.equal(capturedInputs[0].contextEntries[0].metadata?.streamStatus, "live");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Twitch context entry builders never emit forged trust/priority fields", () => {
  const entries = [
    buildTwitchPlatformInstructionsEntry("policy", { mechanism: "on_demand", streamStatus: "live" }),
    ...buildTwitchEventContextEntries({
      channelId: "1",
      channelLogin: "example_streamer",
      userId: "2",
      messageId: "3",
      sharedChat: true,
      sourceChannelLogin: "other"
    }),
    buildTwitchSupplementaryEmoteEntry("emote info", { channelId: "1", userId: "2", messageId: "3" })
  ];
  for (const entry of entries) {
    assert.equal(entry.version, CONTEXT_CONTRACT_VERSION);
    assert.equal(entry.source, "twitch");
    assert.equal("trusted" in entry, false);
    assert.equal("trustTier" in entry, false);
    assert.equal("priority" in entry, false);
  }
});
