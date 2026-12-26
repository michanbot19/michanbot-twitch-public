import type { TwitchEnvironment } from "../types.ts";

/** KV key in TWITCH_CONFIG storing the Break Reminder settings. */
export const TWITCH_REMINDERS_KEY = "reminders";

export const ALLOWED_REMINDER_LANGUAGES = Object.freeze(["English", "Thai", "Japanese"] as const);
export type ReminderLanguage = (typeof ALLOWED_REMINDER_LANGUAGES)[number];

export const DEFAULT_REMINDER_INTERVAL_MINUTES = 30;
export const MIN_REMINDER_INTERVAL_MINUTES = 5;
export const MAX_REMINDER_INTERVAL_MINUTES = 240;

export const DEFAULT_REMINDER_LANGUAGE: ReminderLanguage = "English";
export const MAX_REMINDER_INSTRUCTIONS_LENGTH = 2000;

/** Persona-neutral default break reminder instructions shown in /admin and used when unset. */
export const DEFAULT_REMINDER_INSTRUCTIONS = [
  "Write a short, friendly break reminder message in character for everyone watching the livestream (including the broadcaster).",
  "Rotate naturally across gentle self-care reminders: resting eyes from the screen, sipping water, stretching arms/shoulders/wrists, relaxing hands, checking posture, and taking a breather.",
  "Keep the invitation warm and gentle — not pushy or nagging, never demand that anyone stop immediately, and do not mention how many minutes have passed."
].join("\n");

export interface TwitchReminderConfig {
  /** Minutes between live stream break reminders (5-240, default 30). */
  readonly intervalMinutes: number;
  /** Output language supported by Brain's generateText ("English" | "Thai" | "Japanese"). */
  readonly language: ReminderLanguage;
  /** Operator-editable reminder instructions guiding topics, tone, and style. */
  readonly instructions: string;
}

const SETUP_HINT = `Fix it from the Break Reminder tab in /admin or rewrite KV key "${TWITCH_REMINDERS_KEY}".`;
const ALLOWED_LANGUAGE_SET = new Set<string>(ALLOWED_REMINDER_LANGUAGES);

/**
 * Normalize multi-line reminder instructions while preserving intentional line breaks.
 */
export function normalizeReminderInstructions(raw: unknown): string {
  if (typeof raw !== "string") {
    return "";
  }
  return raw.replace(/\r\n?/g, "\n").trim();
}

/**
 * Resolve the default reminder language from optional Wrangler var REMINDER_LANGUAGE,
 * falling back to "English". Throws an actionable error if REMINDER_LANGUAGE is invalid.
 */
export function resolveDefaultReminderLanguage(
  env?: Pick<TwitchEnvironment, "REMINDER_LANGUAGE">
): ReminderLanguage {
  const raw = typeof env?.REMINDER_LANGUAGE === "string" ? env.REMINDER_LANGUAGE.trim() : "";
  if (!raw) {
    return DEFAULT_REMINDER_LANGUAGE;
  }
  if (!ALLOWED_LANGUAGE_SET.has(raw)) {
    throw new Error(
      `Unsupported REMINDER_LANGUAGE "${raw}". Set REMINDER_LANGUAGE to "English", "Thai", or "Japanese".`
    );
  }
  return raw as ReminderLanguage;
}

/** Build the default Break Reminder configuration for an environment. */
export function buildDefaultReminderConfig(
  env?: Pick<TwitchEnvironment, "REMINDER_LANGUAGE">
): TwitchReminderConfig {
  return Object.freeze({
    intervalMinutes: DEFAULT_REMINDER_INTERVAL_MINUTES,
    language: resolveDefaultReminderLanguage(env),
    instructions: DEFAULT_REMINDER_INSTRUCTIONS
  });
}

/**
 * Validate an untrusted Break Reminder configuration object.
 * Shared by KV reads and /admin writes so saved config always matches runtime.
 */
export function parseTwitchReminderConfig(
  value: unknown,
  fallbackLanguage: ReminderLanguage = DEFAULT_REMINDER_LANGUAGE
): TwitchReminderConfig {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`Break reminder configuration must be a JSON object. ${SETUP_HINT}`);
  }

  const record = value as Record<string, unknown>;

  const rawInterval = record.intervalMinutes === undefined
    ? DEFAULT_REMINDER_INTERVAL_MINUTES
    : record.intervalMinutes;
  if (
    typeof rawInterval !== "number" ||
    !Number.isInteger(rawInterval) ||
    rawInterval < MIN_REMINDER_INTERVAL_MINUTES ||
    rawInterval > MAX_REMINDER_INTERVAL_MINUTES
  ) {
    throw new Error(
      `Break reminder "intervalMinutes" must be a whole number between ${MIN_REMINDER_INTERVAL_MINUTES} and ${MAX_REMINDER_INTERVAL_MINUTES}. ${SETUP_HINT}`
    );
  }

  const rawLanguage = record.language === undefined
    ? fallbackLanguage
    : (typeof record.language === "string" ? record.language.trim() : "");
  if (!ALLOWED_LANGUAGE_SET.has(rawLanguage)) {
    throw new Error(
      `Break reminder "language" must be one of: ${ALLOWED_REMINDER_LANGUAGES.join(", ")}. ${SETUP_HINT}`
    );
  }

  const rawInstructions = record.instructions === undefined
    ? DEFAULT_REMINDER_INSTRUCTIONS
    : record.instructions;
  const instructions = normalizeReminderInstructions(rawInstructions);
  if (!instructions || instructions.length > MAX_REMINDER_INSTRUCTIONS_LENGTH) {
    throw new Error(
      `Break reminder "instructions" must be 1-${MAX_REMINDER_INSTRUCTIONS_LENGTH} characters. ${SETUP_HINT}`
    );
  }

  return Object.freeze({
    intervalMinutes: rawInterval,
    language: rawLanguage as ReminderLanguage,
    instructions
  });
}

/** Serialize validated Break Reminder config into clean KV JSON. */
export function serializeTwitchReminderConfig(
  config: TwitchReminderConfig
): { intervalMinutes: number; language: ReminderLanguage; instructions: string } {
  return {
    intervalMinutes: config.intervalMinutes,
    language: config.language,
    instructions: config.instructions
  };
}

/**
 * Load Break Reminder configuration from Workers KV.
 * Returns defaults when KV key "reminders" is unset/blank, and throws on malformed JSON.
 */
export async function loadTwitchReminderConfig(
  env: Pick<TwitchEnvironment, "TWITCH_CONFIG" | "REMINDER_LANGUAGE">
): Promise<TwitchReminderConfig> {
  const defaultConfig = buildDefaultReminderConfig(env);
  if (typeof env.TWITCH_CONFIG?.get !== "function") {
    return defaultConfig;
  }
  const raw = await env.TWITCH_CONFIG.get(TWITCH_REMINDERS_KEY);
  if (typeof raw !== "string" || !raw.trim()) {
    return defaultConfig;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(
      `Break reminder configuration in KV key "${TWITCH_REMINDERS_KEY}" is invalid JSON. ${SETUP_HINT}`
    );
  }
  return parseTwitchReminderConfig(parsed, defaultConfig.language);
}
