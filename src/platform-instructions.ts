import type { TwitchEnvironment } from "./types.ts";
import { getTwitchIdentity } from "./config/identity.ts";
import { createEmotesModule } from "./modules/emotes.ts";
import { formatEmoteGlossaryInstructions, type TwitchEmoteGlossary } from "./emotes.ts";

export {
  TWITCH_EMOTES_KEY,
  loadTwitchEmotes,
  formatEmoteGlossaryInstructions
} from "./emotes.ts";
export type { TwitchEmoteGlossary } from "./emotes.ts";

/** KV key in the TWITCH_CONFIG namespace owned by this adapter. */
export const TWITCH_INSTRUCTIONS_KEY = "instructions";

/**
 * Brain rejects platformInstructions longer than this. The limit is checked
 * against the final composed text, including the status context below.
 */
export const MAX_PLATFORM_INSTRUCTIONS_LENGTH = 12000;

export type TwitchStreamStatus = "live" | "offline" | "unknown";

type InstructionEnvironment = Pick<
  TwitchEnvironment,
  "TWITCH_CONFIG" | "TWITCH_BROADCASTER_ID" | "TWITCH_BROADCASTER_LOGIN" | "TWITCH_BOT_ID" | "TWITCH_BOT_LOGIN" | "MODULE_EMOTES"
>;

const SETUP_COMMAND =
  `npx wrangler kv key put "${TWITCH_INSTRUCTIONS_KEY}" --binding=TWITCH_CONFIG --path=twitch-instructions.txt --remote`;

/**
 * Load the adapter-owned Twitch instructions from Workers KV.
 * Non-secret but private configuration: never derived from EventSub content,
 * never returned by HTTP routes and never logged. No default fallback.
 */
export async function loadTwitchInstructions(
  env: Pick<TwitchEnvironment, "TWITCH_CONFIG">
): Promise<string> {
  if (typeof env.TWITCH_CONFIG?.get !== "function") {
    throw new Error(
      "TWITCH_CONFIG KV binding is missing. Add it to kv_namespaces in wrangler.jsonc " +
      "(a KV namespace used only by this Worker); see docs/PLATFORM_PERSONA.md."
    );
  }
  const raw = await env.TWITCH_CONFIG.get(TWITCH_INSTRUCTIONS_KEY);
  if (typeof raw !== "string" || !raw.trim()) {
    throw new Error(
      `Twitch instructions are missing: KV key "${TWITCH_INSTRUCTIONS_KEY}" is empty. ` +
      `Set it with '${SETUP_COMMAND}'; see docs/PLATFORM_PERSONA.md.`
    );
  }
  return raw.trim();
}

/**
 * Load formatted emote instructions through the optional emotes module.
 * Returns an empty string when MODULE_EMOTES="disabled" or when no emotes
 * are configured in KV.
 */
export async function loadEmoteInstructions(
  env: Pick<TwitchEnvironment, "TWITCH_CONFIG" | "MODULE_EMOTES">
): Promise<string> {
  const emotesModule = createEmotesModule(env);
  if (!emotesModule) {
    return "";
  }
  return emotesModule.loadInstructions();
}

function resolveEmoteBlock(emotes?: TwitchEmoteGlossary | string | null): string[] {
  if (!emotes) return [];
  const block = typeof emotes === "string"
    ? emotes.trim()
    : formatEmoteGlossaryInstructions(emotes);
  return block ? ["", block] : [];
}

function statusLine(status: TwitchStreamStatus): string {
  switch (status) {
    case "live":
      return "Twitch reports the stream is live right now. You still cannot see or hear the stream.";
    case "offline":
      return "Twitch reports the stream is offline right now.";
    default:
      return "Live status is unknown right now, so don't say whether the stream is live or what the streamer is doing.";
  }
}

/**
 * Append a short trusted context block (and optional channel emote glossary).
 * Detailed character, streamer and stream-awareness rules belong in the KV
 * instructions, not in code.
 */
export function composeTwitchInstructions(
  env: Omit<InstructionEnvironment, "TWITCH_CONFIG" | "MODULE_EMOTES">,
  instructions: string,
  status: TwitchStreamStatus = "unknown",
  emotes?: TwitchEmoteGlossary | string | null
): string {
  const identity = getTwitchIdentity(env);
  const composed = [
    instructions,
    ...resolveEmoteBlock(emotes),
    "",
    "TWITCH CONTEXT FROM THE ADAPTER:",
    `You are the bot @${identity.botLogin}. The streamer is the separate person who owns @${identity.broadcasterLogin}.`,
    statusLine(status)
  ].join("\n");

  if (composed.length > MAX_PLATFORM_INSTRUCTIONS_LENGTH) {
    throw new Error(
      `Twitch instructions are too long (${composed.length} of ${MAX_PLATFORM_INSTRUCTIONS_LENGTH} characters ` +
      `including the adapter context). Shorten KV key "${TWITCH_INSTRUCTIONS_KEY}" or "emotes".`
    );
  }
  return composed;
}

/** Load and compose in one step. */
export async function getTwitchInstructions(
  env: InstructionEnvironment,
  status: TwitchStreamStatus = "unknown"
): Promise<string> {
  const instructions = await loadTwitchInstructions(env);
  return composeTwitchInstructions(env, instructions, status);
}

/**
 * Compose with an optional "emotes you may use" block. The block is
 * best-effort: if it would push the text past Brain's limit, the instructions
 * are composed without it (and still fail loudly if they are too long alone).
 */
export function composeTwitchInstructionsWithEmoteUsage(
  env: Omit<InstructionEnvironment, "TWITCH_CONFIG" | "MODULE_EMOTES">,
  instructions: string,
  status: TwitchStreamStatus,
  emoteUsageBlock: string | null | undefined
): string {
  const block = typeof emoteUsageBlock === "string" ? emoteUsageBlock.trim() : "";
  if (block) {
    try {
      return composeTwitchInstructions(env, instructions, status, block);
    } catch {
      // Fall through: drop the optional block rather than break chat.
    }
  }
  return composeTwitchInstructions(env, instructions, status);
}
