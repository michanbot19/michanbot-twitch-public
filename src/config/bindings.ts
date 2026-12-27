import type {
  TokenKV,
  TwitchBrainGenerator,
  TwitchEnvironment,
  TwitchQueueProducer
} from "../types.ts";

export type TokensKvEnv = Pick<TwitchEnvironment, "TWITCH_TOKENS" | "MICHANBOT_TOKENS">;
export type ReplyQueueEnv = Pick<TwitchEnvironment, "REPLY_QUEUE" | "MICHANBOT_QUEUE">;
export type BrainServiceEnv = Pick<TwitchEnvironment, "BRAIN_SERVICE" | "MICHANBOT_BRAIN">;

/**
 * Resolve the OAuth tokens KV binding with zero-downtime fallback from the
 * generic `TWITCH_TOKENS` name to legacy `MICHANBOT_TOKENS`.
 */
export function getTokensKv(env: Partial<TokensKvEnv> | null | undefined): TokenKV | undefined {
  return env?.TWITCH_TOKENS ?? env?.MICHANBOT_TOKENS;
}

export function getTokensKvBindingName(env: Partial<TokensKvEnv> | null | undefined): "TWITCH_TOKENS" | "MICHANBOT_TOKENS" {
  return env?.TWITCH_TOKENS ? "TWITCH_TOKENS" : env?.MICHANBOT_TOKENS ? "MICHANBOT_TOKENS" : "TWITCH_TOKENS";
}

/**
 * Resolve the reply Queue producer binding with zero-downtime fallback from
 * the generic `REPLY_QUEUE` name to legacy `MICHANBOT_QUEUE`.
 */
export function getReplyQueue(env: Partial<ReplyQueueEnv> | null | undefined): TwitchQueueProducer | undefined {
  return env?.REPLY_QUEUE ?? env?.MICHANBOT_QUEUE;
}

export function getReplyQueueBindingName(env: Partial<ReplyQueueEnv> | null | undefined): "REPLY_QUEUE" | "MICHANBOT_QUEUE" {
  return env?.REPLY_QUEUE ? "REPLY_QUEUE" : env?.MICHANBOT_QUEUE ? "MICHANBOT_QUEUE" : "REPLY_QUEUE";
}

/**
 * Resolve the Brain Worker service binding with zero-downtime fallback from
 * the generic `BRAIN_SERVICE` name to legacy `MICHANBOT_BRAIN`.
 */
export function getBrainService(env: Partial<BrainServiceEnv> | null | undefined): TwitchBrainGenerator | undefined {
  return env?.BRAIN_SERVICE ?? env?.MICHANBOT_BRAIN;
}

export function getBrainServiceBindingName(env: Partial<BrainServiceEnv> | null | undefined): "BRAIN_SERVICE" | "MICHANBOT_BRAIN" {
  return env?.BRAIN_SERVICE ? "BRAIN_SERVICE" : env?.MICHANBOT_BRAIN ? "MICHANBOT_BRAIN" : "BRAIN_SERVICE";
}
