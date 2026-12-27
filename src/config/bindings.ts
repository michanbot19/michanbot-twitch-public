import type {
  TokenKV,
  TwitchBrainGenerator,
  TwitchEnvironment,
  TwitchQueueProducer
} from "../types.ts";

export type TokensKvEnv = Pick<TwitchEnvironment, "TWITCH_TOKENS">;
export type ReplyQueueEnv = Pick<TwitchEnvironment, "REPLY_QUEUE">;
export type BrainServiceEnv = Pick<TwitchEnvironment, "BRAIN_SERVICE">;

/** Resolve the OAuth tokens KV binding (`TWITCH_TOKENS`). */
export function getTokensKv(env: Partial<TokensKvEnv> | null | undefined): TokenKV | undefined {
  return env?.TWITCH_TOKENS;
}

export function getTokensKvBindingName(_env?: Partial<TokensKvEnv> | null): "TWITCH_TOKENS" {
  return "TWITCH_TOKENS";
}

/** Resolve the reply Queue producer binding (`REPLY_QUEUE`). */
export function getReplyQueue(env: Partial<ReplyQueueEnv> | null | undefined): TwitchQueueProducer | undefined {
  return env?.REPLY_QUEUE;
}

export function getReplyQueueBindingName(_env?: Partial<ReplyQueueEnv> | null): "REPLY_QUEUE" {
  return "REPLY_QUEUE";
}

/** Resolve the Brain Worker service binding (`BRAIN_SERVICE`). */
export function getBrainService(env: Partial<BrainServiceEnv> | null | undefined): TwitchBrainGenerator | undefined {
  return env?.BRAIN_SERVICE;
}

export function getBrainServiceBindingName(_env?: Partial<BrainServiceEnv> | null): "BRAIN_SERVICE" {
  return "BRAIN_SERVICE";
}
