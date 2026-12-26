import type { TwitchIdentity } from "./config/identity.ts";
import type {
  EventSubRedemptionEvent,
  QueuedTwitchMessage,
  TwitchEnvironment
} from "./types.ts";
import {
  twitchEventToMessage,
  twitchFollowToMessage,
  twitchRedemptionToMessage
} from "./eventsub/normalize.ts";
import { createRedemptionsModule } from "./modules/redemptions.ts";
import {
  isTwitchFeatureEnabled,
  loadTwitchFeatureFlags,
  resolveFeatureEnabledFlag
} from "./admin/features.ts";
import { loadTwitchFollowConfig } from "./follows/config.ts";

export type TwitchTriggerKind = "chat" | "mention" | "redemption" | "follow";

export interface EventSubSubscriptionCondition {
  readonly broadcaster_user_id?: string;
  readonly moderator_user_id?: string;
  readonly user_id?: string;
  readonly reward_id?: string;
}

export interface EventSubSubscription {
  readonly status?: string;
  readonly type?: string;
  readonly condition?: EventSubSubscriptionCondition;
}

export interface TriggerLogContext {
  readonly mentionedBot: boolean;
  readonly isRedemption: boolean;
  readonly isFollow?: boolean;
  readonly rewardId: string | null;
  readonly [key: string]: unknown;
}

export interface ResolvedTwitchTrigger {
  readonly kind: TwitchTriggerKind;
  readonly requiresGeneration: boolean;
  readonly message: QueuedTwitchMessage;
  readonly emoteCandidateTexts: readonly (string | null | undefined)[];
  readonly logContext: TriggerLogContext;
}

export interface TwitchTriggerContext {
  readonly env: TwitchEnvironment;
  readonly event: unknown;
  readonly identity: TwitchIdentity;
}

export interface TwitchEventSubTrigger {
  readonly name: string;
  readonly subscriptionType: string;
  matchesCondition(
    condition: EventSubSubscriptionCondition | undefined,
    identity: TwitchIdentity
  ): boolean;
  resolve(context: TwitchTriggerContext): Promise<ResolvedTwitchTrigger | null>;
}

function buildBotMentionRegex(botLogin: string, flags: string): RegExp {
  return new RegExp(`@${botLogin}(?![a-z0-9_])`, flags);
}

/** Check whether chat text mentions the configured bot login. */
export function isBotMention(text: string, botLogin: string): boolean {
  return buildBotMentionRegex(botLogin, "i").test(text);
}

/** Remove bot mentions from chat text before emote glossary matching. */
export function stripBotMention(text: string, botLogin: string): string {
  return text.replace(buildBotMentionRegex(botLogin, "gi"), " ");
}

/**
 * Derive trigger classification, emote candidate texts, and log metadata from
 * an already-normalized queue message. Used both by built-in EventSub triggers
 * and as a fallback when enqueueTwitchMessage() is called directly.
 */
export function classifyQueuedMessage(
  input: QueuedTwitchMessage,
  identity: Pick<TwitchIdentity, "botLogin">
): ResolvedTwitchTrigger {
  const isRedemption = Boolean(input.redemption);
  const isFollow = !isRedemption && Boolean(input.follow);
  const mentionedBot = !isRedemption && !isFollow && isBotMention(input.text, identity.botLogin);
  const kind: TwitchTriggerKind = isRedemption
    ? "redemption"
    : isFollow
      ? "follow"
      : mentionedBot
        ? "mention"
        : "chat";
  const textWithoutMention = input.redemption
    ? (input.redemption.userInput || "")
    : isFollow
      ? ""
      : stripBotMention(input.text, identity.botLogin);

  return {
    kind,
    requiresGeneration: mentionedBot || isRedemption || isFollow,
    message: input,
    emoteCandidateTexts: [
      textWithoutMention,
      input.reply?.parentMessageText
    ],
    logContext: {
      mentionedBot,
      isRedemption,
      ...(isFollow ? { isFollow } : {}),
      rewardId: input.redemption?.rewardId || null
    }
  };
}

/** Channel Points custom reward redemption EventSub trigger. */
export const channelPointsRedemptionTrigger: TwitchEventSubTrigger = {
  name: "channel-points-redemption",
  subscriptionType: "channel.channel_points_custom_reward_redemption.add",
  matchesCondition(condition, identity) {
    return condition?.broadcaster_user_id === identity.broadcasterId;
  },
  async resolve({ env, event, identity }) {
    const redemptionEvent = event as EventSubRedemptionEvent | undefined;
    const reward = redemptionEvent?.reward;
    if (!reward || typeof reward !== "object") {
      return null;
    }

    let rule = null;
    try {
      const redemptionsModule = createRedemptionsModule(env);
      if (!redemptionsModule) {
        return null;
      }
      rule = await redemptionsModule.matchReward({
        id: reward.id,
        title: reward.title
      });
    } catch (error) {
      // Acknowledge to Twitch with 200 OK even on malformed KV config so Twitch
      // does not revoke the EventSub webhook subscription after repeated 5xx.
      console.error("Twitch redemptions rule lookup failed", {
        rewardId: typeof reward.id === "string" ? reward.id : null,
        reason: error instanceof Error ? error.message : "unknown_error"
      });
      return null;
    }

    if (!rule) {
      return null;
    }

    const input = twitchRedemptionToMessage(redemptionEvent, rule, identity);
    if (!input) {
      return null;
    }

    return classifyQueuedMessage(input, identity);
  }
};

/**
 * New follower EventSub trigger (channel.follow v2). The subscription's
 * moderator_user_id is the bot account, which must be a channel moderator.
 */
export const channelFollowTrigger: TwitchEventSubTrigger = {
  name: "channel-follow",
  subscriptionType: "channel.follow",
  matchesCondition(condition, identity) {
    return condition?.broadcaster_user_id === identity.broadcasterId;
  },
  async resolve({ env, event, identity }) {
    let config;
    try {
      if (!(await isTwitchFeatureEnabled(env, "follows"))) {
        return null;
      }
      config = await loadTwitchFollowConfig(env);
    } catch (error) {
      // Acknowledge with 200 OK on malformed KV config so Twitch does not
      // revoke the EventSub webhook subscription after repeated 5xx.
      console.error("Twitch follower greeting config lookup failed", {
        reason: error instanceof Error ? error.message : "unknown_error"
      });
      return null;
    }

    const input = twitchFollowToMessage(event, config, identity);
    if (!input) {
      return null;
    }

    return classifyQueuedMessage(input, identity);
  }
};

/** Twitch chat message / @mention EventSub trigger. */
export const chatMentionTrigger: TwitchEventSubTrigger = {
  name: "chat-mention",
  subscriptionType: "channel.chat.message",
  matchesCondition(condition, identity) {
    return (
      condition?.broadcaster_user_id === identity.broadcasterId &&
      condition?.user_id === identity.botId
    );
  },
  async resolve({ env, event, identity }) {
    const flags = await loadTwitchFeatureFlags(env);
    if (!resolveFeatureEnabledFlag("core", flags.core)) {
      return null;
    }

    const input = twitchEventToMessage(event, identity);
    if (!input) {
      return null;
    }

    const resolved = classifyQueuedMessage(input, identity);
    if (resolved.kind === "mention" && !resolveFeatureEnabledFlag("mentions", flags.mentions)) {
      return null;
    }

    return resolved;
  }
};

/** Ordered registry of supported Twitch EventSub triggers. */
export const TWITCH_EVENTSUB_TRIGGERS: readonly TwitchEventSubTrigger[] = Object.freeze([
  channelPointsRedemptionTrigger,
  channelFollowTrigger,
  chatMentionTrigger
]);

/**
 * Dispatch a verified EventSub notification against registered triggers and
 * return the first resolved trigger payload, or null if unmatched/ignored.
 */
export async function resolveEventSubTrigger(
  subscription: EventSubSubscription | undefined,
  event: unknown,
  env: TwitchEnvironment,
  identity: TwitchIdentity,
  triggers: readonly TwitchEventSubTrigger[] = TWITCH_EVENTSUB_TRIGGERS
): Promise<ResolvedTwitchTrigger | null> {
  const subscriptionType = subscription?.type;
  if (!subscriptionType) {
    return null;
  }

  if (!(await isTwitchFeatureEnabled(env, "core"))) {
    return null;
  }

  for (const trigger of triggers) {
    if (
      trigger.subscriptionType === subscriptionType &&
      trigger.matchesCondition(subscription.condition, identity)
    ) {
      const resolved = await trigger.resolve({ env, event, identity });
      if (resolved) {
        return resolved;
      }
    }
  }

  return null;
}
