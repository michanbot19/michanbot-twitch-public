import type { TwitchEnvironment } from "../types.ts";

/** KV key in the TWITCH_CONFIG namespace storing configured Channel Points reward reactions. */
export const TWITCH_REDEMPTIONS_KEY = "redemptions";

export const ALLOWED_REDEMPTION_LANGUAGES = ["auto", "Thai", "Japanese", "English"] as const;
export type RedemptionLanguage = (typeof ALLOWED_REDEMPTION_LANGUAGES)[number];

export interface WeightedRedemptionPrompt {
  readonly prompt: string;
  readonly weight: number;
}

export interface TwitchRedemptionRule {
  /** Single prompt (or first weighted prompt for compatibility). */
  readonly prompt: string;
  /** Optional weighted prompt variants; when set, selectRedemptionPrompt() rolls by weight. */
  readonly prompts?: readonly WeightedRedemptionPrompt[];
  readonly language: RedemptionLanguage;
  readonly enabled: boolean;
}

export type TwitchRedemptionRules = Readonly<Record<string, TwitchRedemptionRule>>;

export const MAX_REWARD_PROMPT_LENGTH = 1000;
export const MAX_WEIGHTED_PROMPTS = 20;
const SETUP_COMMAND =
  `npx wrangler kv key put "${TWITCH_REDEMPTIONS_KEY}" --binding=TWITCH_CONFIG --path=twitch-redemptions.json --remote`;

function parsePromptText(key: string, raw: unknown): string {
  const prompt = typeof raw === "string"
    ? raw.replace(/\s+/g, " ").trim()
    : "";
  if (!prompt || prompt.length > MAX_REWARD_PROMPT_LENGTH) {
    throw new Error(
      `Twitch redemptions configuration in KV key "${TWITCH_REDEMPTIONS_KEY}" has an invalid prompt for "${key}". ` +
      `Prompts must be 1-${MAX_REWARD_PROMPT_LENGTH} characters.`
    );
  }
  return prompt;
}

function parseWeightedPrompts(key: string, rawList: unknown): readonly WeightedRedemptionPrompt[] {
  if (!Array.isArray(rawList) || rawList.length === 0 || rawList.length > MAX_WEIGHTED_PROMPTS) {
    throw new Error(
      `Twitch redemptions configuration in KV key "${TWITCH_REDEMPTIONS_KEY}" has an invalid prompts list for "${key}". ` +
      `Provide an array of 1-${MAX_WEIGHTED_PROMPTS} weighted prompt entries.`
    );
  }

  const parsed: WeightedRedemptionPrompt[] = [];
  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    if (typeof item === "string") {
      parsed.push(Object.freeze({
        prompt: parsePromptText(`${key}[${i}]`, item),
        weight: 1
      }));
      continue;
    }

    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new Error(
        `Twitch redemptions configuration in KV key "${TWITCH_REDEMPTIONS_KEY}" has an invalid prompts[${i}] entry for "${key}". ` +
        "Each item must be a prompt string or { prompt, weight? }."
      );
    }

    const entry = item as Record<string, unknown>;
    const prompt = parsePromptText(`${key}[${i}]`, entry.prompt);
    const weight = entry.weight === undefined ? 1 : entry.weight;
    if (typeof weight !== "number" || !Number.isFinite(weight) || weight <= 0) {
      throw new Error(
        `Twitch redemptions configuration in KV key "${TWITCH_REDEMPTIONS_KEY}" has an invalid weight at prompts[${i}] for "${key}". ` +
        "weight must be a positive finite number."
      );
    }

    parsed.push(Object.freeze({ prompt, weight }));
  }

  return Object.freeze(parsed);
}

function parseRuleEntry(key: string, value: unknown): TwitchRedemptionRule {
  if (typeof value === "string") {
    return Object.freeze({
      prompt: parsePromptText(key, value),
      language: "auto",
      enabled: true
    });
  }

  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(
      `Twitch redemptions configuration in KV key "${TWITCH_REDEMPTIONS_KEY}" has an invalid entry for "${key}". ` +
      "Each entry must be a prompt string or an object with { prompt | prompts, language?, enabled? }."
    );
  }

  const record = value as Record<string, unknown>;
  const hasPrompt = record.prompt !== undefined;
  const hasPrompts = record.prompts !== undefined;
  if (hasPrompt && hasPrompts) {
    throw new Error(
      `Twitch redemptions configuration in KV key "${TWITCH_REDEMPTIONS_KEY}" cannot define both "prompt" and "prompts" for "${key}".`
    );
  }
  if (!hasPrompt && !hasPrompts) {
    throw new Error(
      `Twitch redemptions configuration in KV key "${TWITCH_REDEMPTIONS_KEY}" has a missing prompt or prompts list for "${key}".`
    );
  }

  const rawLanguage = record.language === undefined || record.language === null
    ? "auto"
    : typeof record.language === "string"
      ? record.language.trim()
      : "";
  if (!(ALLOWED_REDEMPTION_LANGUAGES as readonly string[]).includes(rawLanguage)) {
    throw new Error(
      `Twitch redemptions configuration in KV key "${TWITCH_REDEMPTIONS_KEY}" has an invalid language for "${key}". ` +
      `Use one of: ${ALLOWED_REDEMPTION_LANGUAGES.join(", ")}.`
    );
  }

  const enabled = record.enabled === undefined ? true : record.enabled;
  if (typeof enabled !== "boolean") {
    throw new Error(
      `Twitch redemptions configuration in KV key "${TWITCH_REDEMPTIONS_KEY}" has an invalid enabled flag for "${key}". ` +
      "enabled must be true or false."
    );
  }

  if (hasPrompts) {
    const prompts = parseWeightedPrompts(key, record.prompts);
    return Object.freeze({
      prompt: prompts[0].prompt,
      prompts,
      language: rawLanguage as RedemptionLanguage,
      enabled
    });
  }

  return Object.freeze({
    prompt: parsePromptText(key, record.prompt),
    language: rawLanguage as RedemptionLanguage,
    enabled
  });
}

function defaultRandomFloat(): number {
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] / 0x100000000;
  }
  return Math.random();
}

/**
 * Pick one prompt from a redemption rule, rolling by positive float weights
 * when weighted prompt variants are configured.
 */
export function selectRedemptionPrompt(
  rule: Pick<TwitchRedemptionRule, "prompt" | "prompts">,
  random: () => number = defaultRandomFloat
): string {
  const variants = rule.prompts;
  if (!variants || variants.length === 0) {
    return rule.prompt;
  }
  if (variants.length === 1) {
    return variants[0].prompt;
  }

  const totalWeight = variants.reduce((sum, item) => sum + item.weight, 0);
  if (!Number.isFinite(totalWeight) || totalWeight <= 0) {
    return variants[0].prompt;
  }

  const rawRoll = random();
  const clampedRoll = Number.isFinite(rawRoll)
    ? Math.min(Math.max(rawRoll, 0), 1 - Number.EPSILON)
    : 0;
  const target = clampedRoll * totalWeight;

  let cumulative = 0;
  for (const variant of variants) {
    cumulative += variant.weight;
    if (target < cumulative) {
      return variant.prompt;
    }
  }

  return variants[variants.length - 1].prompt;
}

/**
 * Validate and normalize an untrusted object into frozen TwitchRedemptionRules.
 * Shared by both KV loading and /admin writes so saved rules always match runtime validation.
 */
export function parseTwitchRedemptionsObject(parsed: unknown): TwitchRedemptionRules {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(
      `Twitch redemptions configuration in KV key "${TWITCH_REDEMPTIONS_KEY}" must be a JSON object mapping reward IDs or titles to rules. ` +
      `Update it with '${SETUP_COMMAND}'.`
    );
  }

  const rules: Record<string, TwitchRedemptionRule> = {};
  for (const [rawKey, value] of Object.entries(parsed as Record<string, unknown>)) {
    const key = rawKey.trim();
    if (!key) {
      throw new Error(
        `Twitch redemptions configuration in KV key "${TWITCH_REDEMPTIONS_KEY}" contains a blank reward key.`
      );
    }
    if (Object.prototype.hasOwnProperty.call(rules, key)) {
      throw new Error(
        `Twitch redemptions configuration in KV key "${TWITCH_REDEMPTIONS_KEY}" contains a duplicate reward key "${key}".`
      );
    }
    rules[key] = parseRuleEntry(key, value);
  }

  return Object.freeze(rules);
}

/**
 * Serialize validated TwitchRedemptionRules into clean KV JSON format
 * (omitting the compatibility `prompt` field when weighted `prompts` are used).
 */
export function serializeTwitchRedemptions(
  rules: TwitchRedemptionRules
): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const [key, rule] of Object.entries(rules)) {
    if (rule.prompts && rule.prompts.length > 0) {
      out[key] = {
        prompts: rule.prompts.map(item => ({
          weight: item.weight,
          prompt: item.prompt
        })),
        language: rule.language,
        enabled: rule.enabled
      };
    } else {
      out[key] = {
        prompt: rule.prompt,
        language: rule.language,
        enabled: rule.enabled
      };
    }
  }
  return out;
}

/**
 * Load the adapter-owned Channel Points redemption rules from Workers KV.
 * Returns an empty map when the key is unset or blank, and throws an actionable
 * configuration error if the JSON or entries are malformed.
 */
export async function loadTwitchRedemptions(
  env: Pick<TwitchEnvironment, "TWITCH_CONFIG">
): Promise<TwitchRedemptionRules> {
  if (typeof env.TWITCH_CONFIG?.get !== "function") {
    throw new Error(
      "TWITCH_CONFIG KV binding is missing. Add it to kv_namespaces in wrangler.jsonc."
    );
  }

  const raw = await env.TWITCH_CONFIG.get(TWITCH_REDEMPTIONS_KEY);
  if (raw === null || raw === undefined || (typeof raw === "string" && !raw.trim())) {
    return Object.freeze({});
  }

  let parsed: unknown;
  if (typeof raw === "object") {
    parsed = raw;
  } else if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error(
        `Twitch redemptions configuration is invalid JSON in KV key "${TWITCH_REDEMPTIONS_KEY}". ` +
        `Update it with '${SETUP_COMMAND}'.`
      );
    }
  } else {
    throw new Error(
      `Twitch redemptions configuration is invalid: KV key "${TWITCH_REDEMPTIONS_KEY}" must be a JSON string. ` +
      `Update it with '${SETUP_COMMAND}'.`
    );
  }

  return parseTwitchRedemptionsObject(parsed);
}

/**
 * Match a redeemed Twitch reward against configured rules.
 * Priority: exact reward ID match first, then case-insensitive trimmed title match.
 * Returns null if unmatched or explicitly disabled.
 */
export function matchRedemptionRule(
  rules: TwitchRedemptionRules | null | undefined,
  reward: { id?: string | null; title?: string | null } | null | undefined
): TwitchRedemptionRule | null {
  if (!rules || !reward) {
    return null;
  }

  const rewardId = typeof reward.id === "string" ? reward.id.trim() : "";
  if (rewardId && Object.prototype.hasOwnProperty.call(rules, rewardId)) {
    const rule = rules[rewardId];
    return rule.enabled ? rule : null;
  }

  const normalizedTitle = typeof reward.title === "string"
    ? reward.title.trim().toLowerCase()
    : "";
  if (!normalizedTitle) {
    return null;
  }

  for (const [key, rule] of Object.entries(rules)) {
    if (key.trim().toLowerCase() === normalizedTitle) {
      return rule.enabled ? rule : null;
    }
  }

  return null;
}
