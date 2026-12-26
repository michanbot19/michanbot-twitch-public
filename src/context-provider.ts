import type { TwitchStreamStatus } from "./platform-instructions.ts";

/**
 * Common v1 Context Provider contract produced by michanbot-twitch.
 *
 * Matches michanbot-brain's structural ContextEntry contract without requiring
 * a shared package or cross-repo runtime dependency. Trust tiers and assembly
 * priority are controlled exclusively by Brain's authorization policy.
 */

export const CONTEXT_CONTRACT_VERSION = 1 as const;

export type ContextEntryType =
  | "platform_instructions"
  | "platform_context"
  | "event_context"
  | "supplementary_context"
  | "conversation_history"
  | "viewer_language"
  | "observation";

export type ContextProductionMechanism =
  | "request"
  | "on_demand"
  | "cached";

export interface ContextScope {
  readonly platform?: string;
  readonly channelId?: string;
  readonly userId?: string;
  readonly messageId?: string;
}

export type ContextMetadataValue = string | number | boolean | null;

export interface ContextEntry {
  readonly version: typeof CONTEXT_CONTRACT_VERSION;
  readonly source: string;
  readonly type: ContextEntryType;
  readonly content: string;
  readonly mechanism?: ContextProductionMechanism;
  readonly observedAt?: string;
  readonly expiresAt?: string;
  readonly scope?: ContextScope;
  readonly metadata?: Readonly<Record<string, ContextMetadataValue>>;
}

const VALID_TWITCH_LOGIN = /^[a-z0-9_]{1,25}$/i;

/**
 * Wrap composed Twitch platform instructions as a v1 ContextEntry.
 * Used both for on-demand RPC (`getContextEntries`) and request-provided
 * break reminders (`generateText`).
 */
export function buildTwitchPlatformInstructionsEntry(
  composedInstructions: string,
  options: {
    readonly mechanism: ContextProductionMechanism;
    readonly channelId?: string;
    readonly streamStatus?: TwitchStreamStatus;
    readonly observedAt?: string;
  }
): ContextEntry {
  const scope: ContextScope = {
    platform: "twitch",
    ...(options.channelId ? { channelId: options.channelId } : {})
  };
  const metadata: Record<string, ContextMetadataValue> = {};
  if (options.streamStatus) {
    metadata.streamStatus = options.streamStatus;
  }

  return {
    version: CONTEXT_CONTRACT_VERSION,
    source: "twitch",
    type: "platform_instructions",
    content: composedInstructions,
    mechanism: options.mechanism,
    ...(options.observedAt ? { observedAt: options.observedAt } : {}),
    scope,
    ...(Object.keys(metadata).length > 0 ? { metadata } : {})
  };
}

/**
 * Produce Twitch-owned platform context entries for a normalized chat or
 * Channel Points redemption event (broadcaster channel and Shared Chat origin).
 */
export function buildTwitchEventContextEntries(input: {
  readonly channelId: string;
  readonly channelLogin?: string;
  readonly userId: string;
  readonly messageId: string;
  readonly sharedChat: boolean;
  readonly sourceChannelLogin?: string;
}): ContextEntry[] {
  const entries: ContextEntry[] = [];
  const scope: ContextScope = {
    platform: "twitch",
    channelId: input.channelId,
    userId: input.userId,
    messageId: input.messageId
  };

  if (input.channelLogin && VALID_TWITCH_LOGIN.test(input.channelLogin)) {
    entries.push({
      version: CONTEXT_CONTRACT_VERSION,
      source: "twitch",
      type: "platform_context",
      content:
        `Current Twitch broadcaster/streamer channel: @${input.channelLogin}. ` +
        "This is the channel owner, not the bot. This does not establish live status.",
      mechanism: "request",
      scope,
      metadata: { key: "broadcaster_channel" }
    });
  }

  if (
    input.sharedChat &&
    input.sourceChannelLogin &&
    VALID_TWITCH_LOGIN.test(input.sourceChannelLogin)
  ) {
    entries.push({
      version: CONTEXT_CONTRACT_VERSION,
      source: "twitch",
      type: "platform_context",
      content:
        `Shared Chat: This viewer's message originated in Twitch channel "${input.sourceChannelLogin}", ` +
        "participating in a Twitch Shared Chat session.",
      mechanism: "request",
      scope,
      metadata: { key: "shared_chat" }
    });
  }

  return entries;
}

/**
 * Wrap matched Twitch emote meanings as a v1 `supplementary_context` entry.
 */
export function buildTwitchSupplementaryEmoteEntry(
  supplementaryContext: string,
  scope: {
    readonly channelId: string;
    readonly userId: string;
    readonly messageId: string;
  }
): ContextEntry {
  return {
    version: CONTEXT_CONTRACT_VERSION,
    source: "twitch",
    type: "supplementary_context",
    content: supplementaryContext,
    mechanism: "request",
    scope: {
      platform: "twitch",
      channelId: scope.channelId,
      userId: scope.userId,
      messageId: scope.messageId
    },
    metadata: { key: "matched_emotes" }
  };
}
