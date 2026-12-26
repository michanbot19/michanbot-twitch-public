import type {
  EventSubChatEvent,
  EventSubFollowEvent,
  EventSubRedemptionEvent,
  EventSubReply,
  NormalizedReply,
  QueuedTwitchMessage
} from "../types.ts";
import type { TwitchIdentity } from "../config/identity.ts";
import { selectRedemptionPrompt, type WeightedRedemptionPrompt } from "../redemptions.ts";
import { buildTwitchEventContextEntries } from "../context-provider.ts";

// Pure transformation of a verified Twitch chat event. No external I/O.
function normalizeReply(reply: EventSubReply | undefined): NormalizedReply | null {
  if (
    !reply ||
    typeof reply !== "object" ||
    typeof reply.parent_message_body !== "string"
  ) {
    return null;
  }

  const parentMessageText = reply.parent_message_body.trim().slice(0, 1000);
  if (!parentMessageText) {
    return null;
  }

  const parentUsername =
    String(reply.parent_user_login || "").trim() ||
    String(reply.parent_user_name || "").trim();
  const threadUserId = String(reply.thread_user_id || "").trim();
  const threadUsername =
    String(reply.thread_user_login || "").trim() ||
    String(reply.thread_user_name || "").trim();

  return {
    parentMessageId: String(
      reply.parent_message_id || ""
    ).trim(),
    parentMessageText,
    parentUserId: String(
      reply.parent_user_id || ""
    ).trim(),
    parentUsername,
    threadMessageId: String(
      reply.thread_message_id || ""
    ).trim(),
    ...(threadUserId ? { threadUserId } : {}),
    ...(threadUsername ? { threadUsername } : {})
  };
}

// ============================================================
// TWITCH EVENT → NORMALIZED QUEUE MESSAGE
// ============================================================

interface ValidChatEvent extends EventSubChatEvent {
  broadcaster_user_id: string;
  chatter_user_id: string;
  chatter_user_login: string;
  message_id: string;
  message: NonNullable<EventSubChatEvent["message"]> & { text: string };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Narrow required EventSub JSON fields before building the trusted Queue shape. */
function isValidChatEvent(value: unknown, identity: TwitchIdentity): value is ValidChatEvent {
  if (!isRecord(value) || !isRecord(value.message)) {
    return false;
  }

  return (
    value.broadcaster_user_id === identity.broadcasterId &&
    typeof value.chatter_user_id === "string" &&
    value.chatter_user_id.length > 0 &&
    value.chatter_user_id !== identity.botId &&
    typeof value.chatter_user_login === "string" &&
    /^[a-z0-9_]{1,25}$/i.test(value.chatter_user_login) &&
    typeof value.message_id === "string" &&
    value.message_id.length > 0 &&
    typeof value.message.text === "string" &&
    Boolean(value.message.text.trim())
  );
}

export function twitchEventToMessage(value: unknown, identity: TwitchIdentity): QueuedTwitchMessage | null {
  if (!isValidChatEvent(value, identity)) {
    return null;
  }

  const event = value;
  const message = event.message;
  const sourceChannelId =
    typeof event.source_broadcaster_user_id === "string" &&
    event.source_broadcaster_user_id
      ? event.source_broadcaster_user_id
      : event.broadcaster_user_id;

  const sourceChannelLogin =
    typeof event.source_broadcaster_user_login === "string" &&
    event.source_broadcaster_user_login
      ? event.source_broadcaster_user_login
      : typeof event.broadcaster_user_login === "string" &&
        event.broadcaster_user_login
        ? event.broadcaster_user_login
        : identity.broadcasterLogin;

  const reply = normalizeReply(event.reply);

  // Twitch EventSub exposes structured message fragments. Exclude emote
  // identifiers from language detection while preserving the original
  // message text for mentions, chat memory and Gemini context.
  const fragments = message.fragments;
  const languageText = Array.isArray(fragments) && fragments.length
    ? fragments
        .filter(fragment => fragment?.type !== "emote")
        .map(fragment => typeof fragment?.text === "string" ? fragment.text : "")
        .join("")
    : message.text;


  const sharedChat = sourceChannelId !== identity.broadcasterId;
  const contextEntries = buildTwitchEventContextEntries({
    channelId: identity.broadcasterId,
    channelLogin: identity.broadcasterLogin,
    userId: event.chatter_user_id,
    messageId: event.message_id,
    sharedChat,
    sourceChannelLogin
  });

  return {
    platform: "twitch",
    channelId: identity.broadcasterId,
    channelLogin: identity.broadcasterLogin,
    userId: event.chatter_user_id,
    username: event.chatter_user_login,
    text: message.text,
    languageText,
    messageId: event.message_id,

    sourceChannelId,
    sourceChannelLogin,
    sourceMessageId:
      typeof event.source_message_id === "string" &&
      event.source_message_id
        ? event.source_message_id
        : event.message_id,

    sharedChat,

    // Native Twitch Reply metadata.
    // null for ordinary messages.
    reply,

    ...(contextEntries.length > 0 ? { contextEntries } : {}),

    context: []
  };
}

// ============================================================
// TWITCH CHANNEL POINTS REDEMPTION → NORMALIZED QUEUE MESSAGE
// ============================================================

interface ValidRedemptionEvent extends EventSubRedemptionEvent {
  id: string;
  broadcaster_user_id: string;
  user_id: string;
  user_login: string;
  reward: NonNullable<EventSubRedemptionEvent["reward"]> & {
    id: string;
    title: string;
  };
}

function isValidRedemptionEvent(
  value: unknown,
  identity: TwitchIdentity
): value is ValidRedemptionEvent {
  if (!isRecord(value) || !isRecord(value.reward)) {
    return false;
  }

  return (
    value.broadcaster_user_id === identity.broadcasterId &&
    typeof value.id === "string" &&
    value.id.trim().length > 0 &&
    typeof value.user_id === "string" &&
    value.user_id.length > 0 &&
    value.user_id !== identity.botId &&
    typeof value.user_login === "string" &&
    /^[a-z0-9_]{1,25}$/i.test(value.user_login) &&
    typeof value.reward.id === "string" &&
    value.reward.id.trim().length > 0 &&
    typeof value.reward.title === "string" &&
    value.reward.title.trim().length > 0
  );
}

export function twitchRedemptionToMessage(
  value: unknown,
  rule: {
    readonly prompt: string;
    readonly prompts?: readonly WeightedRedemptionPrompt[];
    readonly language: "auto" | "Thai" | "Japanese" | "English";
  },
  identity: TwitchIdentity,
  random?: () => number
): QueuedTwitchMessage | null {
  if (!isValidRedemptionEvent(value, identity)) {
    return null;
  }

  const redemptionId = value.id.trim();
  const rewardId = value.reward.id.trim();
  const rewardTitle = value.reward.title.trim().slice(0, 200);
  const userInput = typeof value.user_input === "string"
    ? value.user_input.trim().slice(0, 500)
    : "";
  const messageId = `redemption:${redemptionId}`;
  const selectedPrompt = selectRedemptionPrompt(rule, random);

  const contextEntries = buildTwitchEventContextEntries({
    channelId: identity.broadcasterId,
    channelLogin: identity.broadcasterLogin,
    userId: value.user_id,
    messageId,
    sharedChat: false,
    sourceChannelLogin: identity.broadcasterLogin
  });

  return {
    platform: "twitch",
    channelId: identity.broadcasterId,
    channelLogin: identity.broadcasterLogin,
    userId: value.user_id,
    username: value.user_login,
    text: userInput || `[Channel Points Redemption: ${rewardTitle}]`,
    languageText: userInput,
    replyLanguage: rule.language === "auto" ? null : rule.language,
    messageId,
    sourceChannelId: identity.broadcasterId,
    sourceChannelLogin: identity.broadcasterLogin,
    sourceMessageId: messageId,
    sharedChat: false,
    reply: null,
    redemption: {
      redemptionId,
      rewardId,
      rewardTitle,
      prompt: selectedPrompt,
      userInput: userInput || null
    },
    ...(contextEntries.length > 0 ? { contextEntries } : {}),
    context: []
  };
}

// ============================================================
// TWITCH CHANNEL FOLLOW → NORMALIZED QUEUE MESSAGE
// ============================================================

interface ValidFollowEvent extends EventSubFollowEvent {
  user_id: string;
  user_login: string;
  broadcaster_user_id: string;
  followed_at: string;
}

function isValidFollowEvent(value: unknown, identity: TwitchIdentity): value is ValidFollowEvent {
  if (!isRecord(value)) {
    return false;
  }

  return (
    value.broadcaster_user_id === identity.broadcasterId &&
    typeof value.user_id === "string" &&
    value.user_id.length > 0 &&
    value.user_id !== identity.botId &&
    value.user_id !== identity.broadcasterId &&
    typeof value.user_login === "string" &&
    /^[a-z0-9_]{1,25}$/i.test(value.user_login) &&
    typeof value.followed_at === "string" &&
    value.followed_at.trim().length > 0 &&
    value.followed_at.length <= 64
  );
}

/**
 * Build a queue message for a new follower greeting. The message ID is derived
 * from the follower and follow timestamp so Twitch webhook retries are
 * deduplicated while a later re-follow is greeted again.
 */
export function twitchFollowToMessage(
  value: unknown,
  config: {
    readonly prompt: string;
    readonly prompts?: readonly WeightedRedemptionPrompt[];
  },
  identity: TwitchIdentity,
  random?: () => number
): QueuedTwitchMessage | null {
  if (!isValidFollowEvent(value, identity)) {
    return null;
  }

  const followedAt = value.followed_at.trim();
  const messageId = `follow:${value.user_id}:${followedAt}`;
  const prompt = selectRedemptionPrompt(config, random);

  const contextEntries = buildTwitchEventContextEntries({
    channelId: identity.broadcasterId,
    channelLogin: identity.broadcasterLogin,
    userId: value.user_id,
    messageId,
    sharedChat: false,
    sourceChannelLogin: identity.broadcasterLogin
  });

  return {
    platform: "twitch",
    channelId: identity.broadcasterId,
    channelLogin: identity.broadcasterLogin,
    userId: value.user_id,
    username: value.user_login,
    text: "[New follower]",
    languageText: "",
    messageId,
    sourceChannelId: identity.broadcasterId,
    sourceChannelLogin: identity.broadcasterLogin,
    sourceMessageId: messageId,
    sharedChat: false,
    reply: null,
    follow: {
      followedAt,
      prompt
    },
    ...(contextEntries.length > 0 ? { contextEntries } : {}),
    context: []
  };
}
