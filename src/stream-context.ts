import type { TwitchEnvironment } from "./types.ts";
import { getTwitchIdentity } from "./config/identity.ts";
import {
  composeTwitchInstructions,
  composeTwitchInstructionsWithEmoteUsage,
  loadTwitchInstructions,
  type TwitchStreamStatus
} from "./platform-instructions.ts";
import {
  buildTwitchPlatformInstructionsEntry,
  type ContextEntry
} from "./context-provider.ts";
import { getStreamStatus } from "./reminders/twitch.ts";
import { formatEmoteUsageInstructions, resolveEmoteUsagePolicy } from "./emotes/usage.ts";

/** Loads the optional "emotes you may use" prompt block ("" when off or unavailable). */
export type EmoteUsageBlockLoader = (env: TwitchEnvironment) => Promise<string>;

export const loadEmoteUsageBlock: EmoteUsageBlockLoader = async env => {
  try {
    return formatEmoteUsageInstructions(await resolveEmoteUsagePolicy(env));
  } catch {
    return "";
  }
};

async function resolveTwitchChatInstructions(
  env: TwitchEnvironment,
  readStatus: typeof getStreamStatus = getStreamStatus,
  logger: Pick<Console, "warn"> = console,
  loadUsageBlock: EmoteUsageBlockLoader = loadEmoteUsageBlock
): Promise<{ readonly composed: string; readonly status: TwitchStreamStatus }> {
  const instructions = await loadTwitchInstructions(env);
  // Validate the base instructions first so configuration errors stay loud.
  composeTwitchInstructions(env, instructions, "unknown");
  const usageBlockPromise = loadUsageBlock(env).catch(() => "");

  try {
    const stream = await readStatus(env);
    if (typeof stream?.online !== "boolean") {
      throw new Error("Invalid Twitch live status result");
    }
    const status: TwitchStreamStatus = stream.online ? "live" : "offline";
    return {
      composed: composeTwitchInstructionsWithEmoteUsage(env, instructions, status, await usageBlockPromise),
      status
    };
  } catch (error) {
    // A temporary Twitch API or token failure must not block chat generation.
    // Do not log any token, instruction text or private message content.
    logger.warn(JSON.stringify({
      component: "michanbot-twitch",
      event: "chat_live_status_unavailable",
      errorType: error instanceof Error ? error.name : "unknown_error"
    }));
    return {
      composed: composeTwitchInstructionsWithEmoteUsage(env, instructions, "unknown", await usageBlockPromise),
      status: "unknown"
    };
  }
}

/**
 * A Twitch-only stream-status lookup for chat messages. Brain never fetches
 * Twitch live status; the Discord adapter remains completely independent.
 *
 * We load the instructions first, so missing configuration always produces
 * an actionable error rather than being treated as "offline".
 */
export async function getTwitchChatInstructions(
  env: TwitchEnvironment,
  readStatus: typeof getStreamStatus = getStreamStatus,
  logger: Pick<Console, "warn"> = console,
  loadUsageBlock: EmoteUsageBlockLoader = loadEmoteUsageBlock
): Promise<string> {
  const { composed } = await resolveTwitchChatInstructions(env, readStatus, logger, loadUsageBlock);
  return composed;
}

/**
 * v1 Context Provider RPC producer returning Twitch's on-demand
 * `platform_instructions` ContextEntry with verified stream status.
 */
export async function getTwitchChatContextEntries(
  env: TwitchEnvironment,
  readStatus: typeof getStreamStatus = getStreamStatus,
  logger: Pick<Console, "warn"> = console,
  loadUsageBlock: EmoteUsageBlockLoader = loadEmoteUsageBlock
): Promise<readonly ContextEntry[]> {
  const { composed, status } = await resolveTwitchChatInstructions(env, readStatus, logger, loadUsageBlock);
  const identity = getTwitchIdentity(env);
  return [
    buildTwitchPlatformInstructionsEntry(composed, {
      mechanism: "on_demand",
      channelId: identity.broadcasterId,
      streamStatus: status,
      observedAt: new Date().toISOString()
    })
  ];
}
