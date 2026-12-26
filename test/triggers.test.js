import test from "node:test";
import assert from "node:assert/strict";
import { identity, identityEnv } from "./support/twitch-identity.js";
import {
  TWITCH_EVENTSUB_TRIGGERS,
  chatMentionTrigger,
  channelPointsRedemptionTrigger,
  channelFollowTrigger,
  classifyQueuedMessage,
  isBotMention,
  stripBotMention,
  resolveEventSubTrigger
} from "../src/triggers.ts";
import { twitchEventToMessage, twitchRedemptionToMessage, twitchFollowToMessage } from "../src/eventsub/normalize.ts";

test("isBotMention and stripBotMention match bot login case-insensitively with username boundaries", () => {
  assert.equal(isBotMention("@example_bot hello", "example_bot"), true);
  assert.equal(isBotMention("hey @EXAMPLE_BOT, hi!", "example_bot"), true);
  assert.equal(isBotMention("!so @example_bot", "example_bot"), true);
  assert.equal(isBotMention("@example_botfan hello", "example_bot"), false);
  assert.equal(isBotMention("hello everyone", "example_bot"), false);

  assert.equal(
    stripBotMention("@example_bot hi @example_bot @example_botfan", "example_bot"),
    "  hi   @example_botfan"
  );
});

test("classifyQueuedMessage distinguishes ordinary chat, mention, and redemption triggers", () => {
  const ordinary = twitchEventToMessage({
    broadcaster_user_id: identity.broadcasterId,
    chatter_user_id: "222",
    chatter_user_login: "viewer",
    message_id: "m-chat",
    message: { text: "hello chat" }
  }, identity);
  const ordinaryTrigger = classifyQueuedMessage(ordinary, identity);
  assert.equal(ordinaryTrigger.kind, "chat");
  assert.equal(ordinaryTrigger.requiresGeneration, false);
  assert.deepEqual(ordinaryTrigger.logContext, {
    mentionedBot: false,
    isRedemption: false,
    rewardId: null
  });

  const mention = twitchEventToMessage({
    broadcaster_user_id: identity.broadcasterId,
    chatter_user_id: "222",
    chatter_user_login: "viewer",
    message_id: "m-mention",
    message: { text: "@example_bot Kappa" },
    reply: {
      parent_message_id: "p1",
      parent_message_body: "parent PogChamp",
      parent_user_id: "333",
      parent_user_login: "other"
    }
  }, identity);
  const mentionTrigger = classifyQueuedMessage(mention, identity);
  assert.equal(mentionTrigger.kind, "mention");
  assert.equal(mentionTrigger.requiresGeneration, true);
  assert.deepEqual(mentionTrigger.emoteCandidateTexts, ["  Kappa", "parent PogChamp"]);
  assert.deepEqual(mentionTrigger.logContext, {
    mentionedBot: true,
    isRedemption: false,
    rewardId: null
  });

  const redemption = twitchRedemptionToMessage({
    id: "red-1",
    broadcaster_user_id: identity.broadcasterId,
    user_id: "222",
    user_login: "viewer",
    user_input: "hello @example_bot Kappa",
    reward: { id: "reward-1", title: "Say Hi" }
  }, { prompt: "Greet the viewer!", language: "auto" }, identity);
  const redemptionTrigger = classifyQueuedMessage(redemption, identity);
  assert.equal(redemptionTrigger.kind, "redemption");
  assert.equal(redemptionTrigger.requiresGeneration, true);
  assert.deepEqual(redemptionTrigger.emoteCandidateTexts, ["hello @example_bot Kappa", undefined]);
  assert.deepEqual(redemptionTrigger.logContext, {
    mentionedBot: false,
    isRedemption: true,
    rewardId: "reward-1"
  });
});

test("resolveEventSubTrigger dispatches built-in chat and redemption triggers with condition checks", async () => {
  assert.deepEqual(TWITCH_EVENTSUB_TRIGGERS, [
    channelPointsRedemptionTrigger,
    channelFollowTrigger,
    chatMentionTrigger
  ]);

  const chatEvent = {
    broadcaster_user_id: identity.broadcasterId,
    chatter_user_id: "222",
    chatter_user_login: "viewer",
    message_id: "m-1",
    message: { text: "@example_bot hi" }
  };

  // Mismatched bot user_id condition is ignored.
  const wrongUser = await resolveEventSubTrigger(
    {
      type: "channel.chat.message",
      condition: { broadcaster_user_id: identity.broadcasterId, user_id: "other-bot" }
    },
    chatEvent,
    identityEnv,
    identity
  );
  assert.equal(wrongUser, null);

  // Matching chat mention resolves cleanly.
  const resolvedMention = await resolveEventSubTrigger(
    {
      type: "channel.chat.message",
      condition: { broadcaster_user_id: identity.broadcasterId, user_id: identity.botId }
    },
    chatEvent,
    identityEnv,
    identity
  );
  assert.equal(resolvedMention?.kind, "mention");
  assert.equal(resolvedMention?.requiresGeneration, true);
  assert.equal(resolvedMention?.message.messageId, "m-1");

  // Matching redemption resolves against KV rule.
  const redemptionEnv = {
    ...identityEnv,
    TWITCH_CONFIG: {
      async get(key) {
        return key === "redemptions" ? JSON.stringify({ "reward-1": "Say hi!" }) : null;
      }
    }
  };
  const resolvedRedemption = await resolveEventSubTrigger(
    {
      type: "channel.channel_points_custom_reward_redemption.add",
      condition: { broadcaster_user_id: identity.broadcasterId }
    },
    {
      id: "red-1",
      broadcaster_user_id: identity.broadcasterId,
      user_id: "222",
      user_login: "viewer",
      reward: { id: "reward-1", title: "Say Hi" }
    },
    redemptionEnv,
    identity
  );
  assert.equal(resolvedRedemption?.kind, "redemption");
  assert.equal(resolvedRedemption?.requiresGeneration, true);
  assert.equal(resolvedRedemption?.message.messageId, "redemption:red-1");
  assert.equal(resolvedRedemption?.logContext.rewardId, "reward-1");

  // Unknown subscription type returns null.
  const unknown = await resolveEventSubTrigger(
    { type: "channel.raid", condition: { broadcaster_user_id: identity.broadcasterId } },
    {},
    identityEnv,
    identity
  );
  assert.equal(unknown, null);
});

test("channelPointsRedemptionTrigger swallows malformed KV errors and returns null so Twitch receives 200 OK", async () => {
  const originalError = console.error;
  const errors = [];
  console.error = (...args) => errors.push(args);
  try {
    const resolved = await resolveEventSubTrigger(
      {
        type: "channel.channel_points_custom_reward_redemption.add",
        condition: { broadcaster_user_id: identity.broadcasterId }
      },
      {
        id: "red-bad",
        broadcaster_user_id: identity.broadcasterId,
        user_id: "222",
        user_login: "viewer",
        reward: { id: "reward-1", title: "Say Hi" }
      },
      {
        ...identityEnv,
        TWITCH_CONFIG: { async get() { return "{bad json"; } }
      },
      identity
    );
    assert.equal(resolved, null);
    assert.equal(errors.length, 1);
    assert.equal(errors[0][0], "Twitch redemptions rule lookup failed");
  } finally {
    console.error = originalError;
  }
});

test("resolveEventSubTrigger supports registering custom triggers without modifying webhook or queue", async () => {
  const customTrigger = {
    name: "custom-raid",
    subscriptionType: "channel.raid",
    matchesCondition(condition, id) {
      return condition?.broadcaster_user_id === id.broadcasterId;
    },
    async resolve({ identity: id }) {
      return {
        kind: "mention",
        requiresGeneration: true,
        message: {
          platform: "twitch",
          channelId: id.broadcasterId,
          channelLogin: id.broadcasterLogin,
          userId: "999",
          username: "raider",
          text: "[Raid]",
          languageText: "",
          messageId: "raid:1",
          sourceChannelId: id.broadcasterId,
          sourceChannelLogin: id.broadcasterLogin,
          sourceMessageId: "raid:1",
          sharedChat: false,
          reply: null,
          context: []
        },
        emoteCandidateTexts: [],
        logContext: {
          mentionedBot: false,
          isRedemption: false,
          rewardId: null
        }
      };
    }
  };

  const resolved = await resolveEventSubTrigger(
    {
      type: "channel.raid",
      condition: { broadcaster_user_id: identity.broadcasterId }
    },
    {},
    identityEnv,
    identity,
    [...TWITCH_EVENTSUB_TRIGGERS, customTrigger]
  );

  assert.equal(resolved?.message.messageId, "raid:1");
  assert.equal(resolved?.requiresGeneration, true);
});

const followEvent = {
  user_id: "333",
  user_login: "new_fan",
  user_name: "New_Fan",
  broadcaster_user_id: identity.broadcasterId,
  broadcaster_user_login: identity.broadcasterLogin,
  followed_at: "2026-12-17T10:00:00.123Z"
};
const followSubscription = {
  type: "channel.follow",
  condition: { broadcaster_user_id: identity.broadcasterId, moderator_user_id: identity.botId }
};

test("twitchFollowToMessage builds a deduplicable greeting message and rejects invalid events", () => {
  const message = twitchFollowToMessage(followEvent, { prompt: "Welcome them!" }, identity);
  assert.equal(message.messageId, "follow:333:2026-12-17T10:00:00.123Z");
  assert.equal(message.username, "new_fan");
  assert.equal(message.languageText, "");
  assert.equal(message.reply, null);
  assert.deepEqual(message.follow, { followedAt: "2026-12-17T10:00:00.123Z", prompt: "Welcome them!" });
  assert.equal(message.redemption, undefined);

  const weighted = twitchFollowToMessage(
    followEvent,
    { prompt: "A", prompts: [{ prompt: "A", weight: 0.5 }, { prompt: "B", weight: 0.5 }] },
    identity,
    () => 0.9
  );
  assert.equal(weighted.follow.prompt, "B");

  assert.equal(twitchFollowToMessage({ ...followEvent, broadcaster_user_id: "other" }, { prompt: "x" }, identity), null);
  assert.equal(twitchFollowToMessage({ ...followEvent, user_id: identity.botId }, { prompt: "x" }, identity), null);
  assert.equal(twitchFollowToMessage({ ...followEvent, user_login: "bad login" }, { prompt: "x" }, identity), null);
  assert.equal(twitchFollowToMessage({ ...followEvent, followed_at: "" }, { prompt: "x" }, identity), null);
});

test("classifyQueuedMessage marks follows as generation-required follow triggers", () => {
  const message = twitchFollowToMessage(followEvent, { prompt: "Welcome!" }, identity);
  const trigger = classifyQueuedMessage(message, identity);
  assert.equal(trigger.kind, "follow");
  assert.equal(trigger.requiresGeneration, true);
  assert.deepEqual(trigger.emoteCandidateTexts, ["", undefined]);
  assert.equal(trigger.logContext.isFollow, true);
  assert.equal(trigger.logContext.isRedemption, false);
});

const FOLLOWS_ON = JSON.stringify({ follows: { enabled: true } });

test("channelFollowTrigger uses KV prompt, falls back to the default, and honors the master switch", async () => {
  const configured = await resolveEventSubTrigger(
    followSubscription,
    followEvent,
    {
      ...identityEnv,
      TWITCH_CONFIG: {
        async get(key) {
          if (key === "features") return FOLLOWS_ON;
          return key === "follows" ? JSON.stringify({ prompt: "Say welcome in Thai!" }) : null;
        }
      }
    },
    identity
  );
  assert.equal(configured?.kind, "follow");
  assert.equal(configured?.message.follow.prompt, "Say welcome in Thai!");

  const fallback = await resolveEventSubTrigger(
    followSubscription,
    followEvent,
    { ...identityEnv, TWITCH_CONFIG: { async get(key) { return key === "features" ? FOLLOWS_ON : null; } } },
    identity
  );
  assert.match(fallback?.message.follow.prompt, /just followed the channel/);

  const disabled = await resolveEventSubTrigger(
    followSubscription,
    followEvent,
    {
      ...identityEnv,
      TWITCH_CONFIG: {
        async get(key) {
          return key === "features" ? JSON.stringify({ follows: { enabled: false } }) : null;
        }
      }
    },
    identity
  );
  assert.equal(disabled, null);

  // Opt-in: with no saved flag at all, follow events are ignored.
  const unset = await resolveEventSubTrigger(
    followSubscription,
    followEvent,
    { ...identityEnv, TWITCH_CONFIG: { async get() { return null; } } },
    identity
  );
  assert.equal(unset, null);

  const otherChannel = await resolveEventSubTrigger(
    { type: "channel.follow", condition: { broadcaster_user_id: "other" } },
    followEvent,
    identityEnv,
    identity
  );
  assert.equal(otherChannel, null);
});

test("channelFollowTrigger swallows malformed KV config so Twitch receives 200 OK", async () => {
  const originalError = console.error;
  const errors = [];
  console.error = (...args) => errors.push(args);
  try {
    const resolved = await resolveEventSubTrigger(
      followSubscription,
      followEvent,
      {
        ...identityEnv,
        TWITCH_CONFIG: { async get(key) { return key === "features" ? FOLLOWS_ON : key === "follows" ? "{bad json" : null; } }
      },
      identity
    );
    assert.equal(resolved, null);
    assert.equal(errors.length, 1);
    assert.equal(errors[0][0], "Twitch follower greeting config lookup failed");
  } finally {
    console.error = originalError;
  }
});
