/** Structural runtime contracts for the existing Twitch adapter bindings.
 * No KV, D1, Queue or RPC schema changes are introduced by these types.
 */
export interface OAuthTokenData {
  access_token?: string;
  refresh_token?: string;
  expires_at?: number;
  expires_in?: number;
  scope?: string[] | string;
  user_id?: string;
  validated_at?: number;
}
export interface TokenKV {
  get(key: string): Promise<string | null>;
  get(key: string, type: "json"): Promise<OAuthTokenData | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}
/** Structural view of the TWITCH_CONFIG namespace (put/delete are optional for read-only mocks). */
export interface ConfigKV {
  get(key: string): Promise<string | null>;
  put?(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete?(key: string): Promise<void>;
}
export interface D1Statement {
  bind(...values: Array<string | number | null>): D1Statement;
  run(): Promise<{ meta?: { changes?: number } }>;
  all(): Promise<{ results?: Array<Record<string, unknown>> }>;
}
export interface RemindersDatabase {
  prepare(query: string): D1Statement;
}

/** The existing version-one envelope consumed by michanbot-brain. */
export interface QueuedTwitchChatJob {
  readonly version: 1;
  readonly message: QueuedTwitchMessage;
}

/** Narrow producer contract: only the existing Twitch queue job is supported. */
export interface TwitchQueueProducer {
  send(body: QueuedTwitchChatJob): Promise<void>;
}

import type { ContextEntry } from "./context-provider.ts";
export type { ContextEntry } from "./context-provider.ts";

export type BrainDiagnosticStatus = "ok" | "warn" | "fail";
export type BrainDiagnosticStepStatus = BrainDiagnosticStatus | "skipped";

export interface BrainDiagnosticCheck {
  readonly id: string;
  readonly label: string;
  readonly status: BrainDiagnosticStatus;
  readonly summary: string;
  readonly fix?: string;
}

export interface BrainModelDiagnostic {
  readonly model: string;
  readonly role: "primary" | "fallback";
  readonly status: "ready" | "rate_limited" | "daily_limited";
  readonly resumeAt: number | null;
}

export interface BrainHealthDiagnostics {
  readonly ok: boolean;
  readonly checkedAt: number;
  readonly botLogin: string | null;
  readonly defaultLanguage: string | null;
  readonly models: readonly BrainModelDiagnostic[];
  readonly checks: readonly BrainDiagnosticCheck[];
}

export interface BrainDiagnosticStep {
  readonly id: string;
  readonly label: string;
  readonly status: BrainDiagnosticStepStatus;
  readonly summary: string;
  readonly fix?: string;
  readonly durationMs?: number;
}

export interface BrainTwitchReplyDiagnostic {
  readonly ok: boolean;
  readonly failedStage: string | null;
  readonly reason: string;
  readonly fix?: string;
  readonly replyText: string | null;
  readonly model: string | null;
  readonly delivered: boolean;
  readonly duplicate?: boolean;
  readonly twitchMessageId: string | null;
  readonly botLogin: string | null;
  readonly totalDurationMs: number;
  readonly modelAttempts: readonly Record<string, unknown>[];
  readonly steps: readonly BrainDiagnosticStep[];
}

/** Private Brain RPCs accessible through the MICHANBOT_BRAIN service binding. */
export interface TwitchBrainGenerator {
  generateText(input: {
    prompt: string;
    language: string;
    maxLength: number;
    platform?: "twitch";
    platformInstructions?: string;
    contextEntries?: readonly ContextEntry[];
  }): Promise<{ text: string; model: string }>;
  getHealthDiagnostics?(): Promise<BrainHealthDiagnostics>;
  diagnoseTwitchReply?(input: QueuedTwitchMessage): Promise<BrainTwitchReplyDiagnostic>;
}

export interface TwitchEnvironment {
  /** Required plain-text vars (or resolved from TWITCH_CONFIG KV when configured via /setup); keep Twitch and Brain account IDs aligned. */
  TWITCH_BROADCASTER_ID: string;
  TWITCH_BROADCASTER_LOGIN: string;
  TWITCH_BOT_ID: string;
  TWITCH_BOT_LOGIN: string;
  TWITCH_CLIENT_ID: string;
  TWITCH_CLIENT_SECRET: string;
  TWITCH_REDIRECT_URI: string;
  TWITCH_EVENTSUB_SECRET: string;
  /** Optional one-time bootstrap secret arming /setup until setup_completed is latched in D1. */
  SETUP_TOKEN?: string;
  /** Optional ongoing passphrase secret (>= 16 chars) arming /admin settings UI; returns 404 when unset. */
  ADMIN_TOKEN?: string;
  /** Shared config namespace; Twitch-only instructions live at key "instructions", optional emote glossary at "emotes", optional redemption rules at "redemptions", optional follower greeting at "follows", optional break reminder settings at "reminders", and optional /setup identity at "identity". */
  TWITCH_CONFIG: ConfigKV;
  MICHANBOT_TOKENS: TokenKV;
  MICHANBOT_QUEUE: TwitchQueueProducer;
  MICHANBOT_BRAIN: TwitchBrainGenerator;
  TWITCH_REMINDERS_DB: RemindersDatabase;
  MODULE_DELIVERY?: string;
  MODULE_REMINDERS?: string;
  MODULE_EMOTES?: string;
  MODULE_REDEMPTIONS?: string;
  /** Optional default reminder language ("English", "Thai", or "Japanese") when KV key "reminders" is unset. Defaults to "English". */
  REMINDER_LANGUAGE?: string;
}
export interface EventSubReply {
  parent_message_id?: string;
  parent_message_body?: string;
  parent_user_id?: string;
  parent_user_login?: string;
  parent_user_name?: string;
  thread_message_id?: string;
  thread_user_id?: string;
  thread_user_login?: string;
  thread_user_name?: string;
}
export interface EventSubChatEvent {
  broadcaster_user_id?: string;
  broadcaster_user_login?: string;
  chatter_user_id?: string;
  chatter_user_login?: string;
  message_id?: string;
  message?: {
    text?: string;
    fragments?: Array<{ type?: string; text?: string } | null>;
  };
  source_broadcaster_user_id?: string;
  source_broadcaster_user_login?: string;
  source_message_id?: string;
  channel_points_custom_reward_id?: string | null;
  reply?: EventSubReply;
}
export interface EventSubRedemptionEvent {
  id?: string;
  broadcaster_user_id?: string;
  broadcaster_user_login?: string;
  broadcaster_user_name?: string;
  user_id?: string;
  user_login?: string;
  user_name?: string;
  user_input?: string;
  status?: string;
  reward?: {
    id?: string;
    title?: string;
    cost?: number;
    prompt?: string;
  };
  redeemed_at?: string;
}
/** EventSub channel.follow (v2) notification payload. */
export interface EventSubFollowEvent {
  user_id?: string;
  user_login?: string;
  user_name?: string;
  broadcaster_user_id?: string;
  broadcaster_user_login?: string;
  broadcaster_user_name?: string;
  followed_at?: string;
}
export interface NormalizedReply {
  parentMessageId: string;
  parentMessageText: string;
  parentUserId: string;
  parentUsername: string;
  threadMessageId: string;
  threadUserId?: string;
  threadUsername?: string;
}
export interface TwitchRedemptionContext {
  readonly redemptionId: string;
  readonly rewardId: string;
  readonly rewardTitle: string;
  readonly prompt: string;
  readonly userInput: string | null;
}
export interface TwitchFollowContext {
  /** RFC3339 timestamp from the channel.follow event. */
  readonly followedAt: string;
  /** Trusted greeting directive configured by the channel owner. */
  readonly prompt: string;
}
export interface QueuedTwitchMessage {
  platform: "twitch";
  channelId: string;
  /** Broadcaster channel login; differs from Shared Chat origin. */
  channelLogin?: string;
  userId: string;
  username: string;
  text: string;
  languageText: string;
  /** Optional explicit reply language override (for example per-reward redemption config). */
  replyLanguage?: "Thai" | "Japanese" | "English" | null;
  messageId: string;
  sourceChannelId: string;
  sourceChannelLogin: string;
  sourceMessageId: string;
  sharedChat: boolean;
  reply: NormalizedReply | null;
  /** Optional Channel Points redemption directive and viewer input. */
  redemption?: TwitchRedemptionContext | null;
  /** Optional new-follower greeting directive. */
  follow?: TwitchFollowContext | null;
  /** Optional adapter-supplied supplementary context for this specific message. */
  supplementaryContext?: string | null;
  /** Optional v1 Context Provider entries owned by michanbot-twitch. */
  contextEntries?: readonly ContextEntry[];
  context: unknown[];
}
