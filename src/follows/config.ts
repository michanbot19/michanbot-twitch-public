import type { TwitchEnvironment } from "../types.ts";
import {
  MAX_REWARD_PROMPT_LENGTH,
  MAX_WEIGHTED_PROMPTS,
  type WeightedRedemptionPrompt
} from "../redemptions/rules.ts";

/** KV key in the TWITCH_CONFIG namespace storing the new-follower greeting configuration. */
export const TWITCH_FOLLOWS_KEY = "follows";

/** Used when the channel owner has not configured any greeting prompt yet. */
export const DEFAULT_FOLLOW_PROMPT =
  "Warmly welcome this viewer who just followed the channel, in one short, friendly sentence.";

export const MAX_FOLLOW_PROMPT_LENGTH = MAX_REWARD_PROMPT_LENGTH;
export const MAX_FOLLOW_PROMPTS = MAX_WEIGHTED_PROMPTS;

/**
 * New-follower greeting configuration. Uses the same weighted prompt shape as
 * Point Redemption so the /admin prompt editor and prompt selection are shared.
 */
export interface TwitchFollowConfig {
  readonly prompt: string;
  readonly prompts?: readonly WeightedRedemptionPrompt[];
}

const SETUP_HINT = `Fix it from the Follower Greeting tab in /admin or rewrite KV key "${TWITCH_FOLLOWS_KEY}".`;

function parsePrompt(label: string, raw: unknown): string {
  const prompt = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  if (!prompt || prompt.length > MAX_FOLLOW_PROMPT_LENGTH) {
    throw new Error(
      `Follower greeting ${label} must be 1-${MAX_FOLLOW_PROMPT_LENGTH} characters. ${SETUP_HINT}`
    );
  }
  return prompt;
}

/**
 * Validate an untrusted follower greeting object. Accepts either
 * `{ prompt }` or `{ prompts: [{ prompt, weight? }] }` (or a bare string).
 * Shared by KV loading and /admin writes so saved config always matches runtime.
 */
export function parseTwitchFollowConfig(value: unknown): TwitchFollowConfig {
  if (typeof value === "string") {
    return Object.freeze({ prompt: parsePrompt("prompt", value) });
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`Follower greeting configuration must be a JSON object. ${SETUP_HINT}`);
  }

  const record = value as Record<string, unknown>;
  const hasPrompt = record.prompt !== undefined;
  const hasPrompts = record.prompts !== undefined;
  if (hasPrompt === hasPrompts) {
    throw new Error(`Follower greeting configuration needs exactly one of "prompt" or "prompts". ${SETUP_HINT}`);
  }

  if (hasPrompt) {
    return Object.freeze({ prompt: parsePrompt("prompt", record.prompt) });
  }

  const list = record.prompts;
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_FOLLOW_PROMPTS) {
    throw new Error(
      `Follower greeting "prompts" must be an array of 1-${MAX_FOLLOW_PROMPTS} entries. ${SETUP_HINT}`
    );
  }

  const prompts: WeightedRedemptionPrompt[] = list.map((item, index) => {
    if (typeof item === "string") {
      return Object.freeze({ prompt: parsePrompt(`prompt #${index + 1}`, item), weight: 1 });
    }
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new Error(`Follower greeting prompt #${index + 1} must be a string or { prompt, weight? }. ${SETUP_HINT}`);
    }
    const entry = item as Record<string, unknown>;
    const weight = entry.weight === undefined ? 1 : entry.weight;
    if (typeof weight !== "number" || !Number.isFinite(weight) || weight <= 0) {
      throw new Error(`Follower greeting prompt #${index + 1} weight must be a positive number. ${SETUP_HINT}`);
    }
    return Object.freeze({ prompt: parsePrompt(`prompt #${index + 1}`, entry.prompt), weight });
  });

  return Object.freeze({ prompt: prompts[0].prompt, prompts: Object.freeze(prompts) });
}

/** Serialize validated config into clean KV JSON (mirrors Point Redemption's format). */
export function serializeTwitchFollowConfig(config: TwitchFollowConfig): Record<string, unknown> {
  if (config.prompts && config.prompts.length > 1) {
    return {
      prompts: config.prompts.map(item => ({ weight: item.weight, prompt: item.prompt }))
    };
  }
  return { prompt: config.prompts?.[0]?.prompt ?? config.prompt };
}

/** Default greeting used when KV has no configuration. */
export const DEFAULT_FOLLOW_CONFIG: TwitchFollowConfig = Object.freeze({ prompt: DEFAULT_FOLLOW_PROMPT });

/**
 * Load the follower greeting configuration from Workers KV. Returns the
 * default greeting when the key is unset, and throws on malformed JSON.
 */
export async function loadTwitchFollowConfig(
  env: Pick<TwitchEnvironment, "TWITCH_CONFIG">
): Promise<TwitchFollowConfig> {
  if (typeof env.TWITCH_CONFIG?.get !== "function") {
    throw new Error("TWITCH_CONFIG KV binding is missing. Add it to kv_namespaces in wrangler.jsonc.");
  }
  const raw = await env.TWITCH_CONFIG.get(TWITCH_FOLLOWS_KEY);
  if (typeof raw !== "string" || !raw.trim()) {
    return DEFAULT_FOLLOW_CONFIG;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Follower greeting configuration in KV key "${TWITCH_FOLLOWS_KEY}" is invalid JSON. ${SETUP_HINT}`);
  }
  return parseTwitchFollowConfig(parsed);
}
