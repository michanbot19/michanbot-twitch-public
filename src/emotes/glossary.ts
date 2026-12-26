import type { TwitchEnvironment } from "../types.ts";

/** KV key in the TWITCH_CONFIG namespace storing the channel emote meaning dictionary. */
export const TWITCH_EMOTES_KEY = "emotes";

export type TwitchEmoteGlossary = Readonly<Record<string, string>>;

const EMOTES_SETUP_COMMAND =
  `npx wrangler kv key put "${TWITCH_EMOTES_KEY}" --binding=TWITCH_CONFIG --path=twitch-emotes.json --remote`;

export const EMOTE_CODE_PATTERN = /^[A-Za-z0-9_]{2,64}$/;

/**
 * Validate and normalize an untrusted object into a frozen TwitchEmoteGlossary.
 * Shared by both KV loading and /admin writes so saved data always matches runtime rules.
 */
export function parseTwitchEmotesObject(parsed: unknown): TwitchEmoteGlossary {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(
      `Twitch emotes configuration in KV key "${TWITCH_EMOTES_KEY}" must be a JSON object mapping emote codes to meanings. ` +
      `Update it with '${EMOTES_SETUP_COMMAND}'; see docs/PLATFORM_PERSONA.md.`
    );
  }

  const glossary: Record<string, string> = {};
  for (const [code, meaning] of Object.entries(parsed as Record<string, unknown>)) {
    const trimmedCode = code.trim();
    if (!EMOTE_CODE_PATTERN.test(trimmedCode)) {
      throw new Error(
        `Twitch emotes configuration in KV key "${TWITCH_EMOTES_KEY}" contains an invalid emote code. ` +
        "Emote codes must be 2-64 alphanumeric/underscore characters."
      );
    }
    if (Object.prototype.hasOwnProperty.call(glossary, trimmedCode)) {
      throw new Error(
        `Twitch emotes configuration in KV key "${TWITCH_EMOTES_KEY}" contains a duplicate emote code "${trimmedCode}".`
      );
    }
    const normalizedMeaning = typeof meaning === "string"
      ? meaning.replace(/\s+/g, " ").trim()
      : "";
    if (!normalizedMeaning) {
      throw new Error(
        `Twitch emotes configuration in KV key "${TWITCH_EMOTES_KEY}" contains an invalid meaning for "${trimmedCode}". ` +
        "Each emote meaning must be a non-empty string."
      );
    }
    glossary[trimmedCode] = normalizedMeaning;
  }

  return Object.freeze(glossary);
}

/**
 * Load the adapter-owned Twitch emote meaning dictionary from Workers KV.
 * Returns an empty object when the key is unset or blank, and throws an actionable
 * configuration error if the key contains invalid JSON or malformed entries.
 */
export async function loadTwitchEmotes(
  env: Pick<TwitchEnvironment, "TWITCH_CONFIG">
): Promise<TwitchEmoteGlossary> {
  if (typeof env.TWITCH_CONFIG?.get !== "function") {
    throw new Error(
      "TWITCH_CONFIG KV binding is missing. Add it to kv_namespaces in wrangler.jsonc " +
      "(a KV namespace used only by this Worker); see docs/PLATFORM_PERSONA.md."
    );
  }
  const raw = await env.TWITCH_CONFIG.get(TWITCH_EMOTES_KEY);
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
        `Twitch emotes configuration is invalid JSON in KV key "${TWITCH_EMOTES_KEY}". ` +
        `Update it with '${EMOTES_SETUP_COMMAND}'; see docs/PLATFORM_PERSONA.md.`
      );
    }
  } else {
    throw new Error(
      `Twitch emotes configuration is invalid: KV key "${TWITCH_EMOTES_KEY}" must be a JSON string. ` +
      `Update it with '${EMOTES_SETUP_COMMAND}'; see docs/PLATFORM_PERSONA.md.`
    );
  }

  return parseTwitchEmotesObject(parsed);
}

/**
 * Match only known emotes from the glossary that appear in the provided message
 * texts (or explicit emote token list). Unknown tokens or emotes not in the
 * glossary are safely ignored and never break processing.
 */
export function matchEmotesInMessage(
  glossary: TwitchEmoteGlossary | null | undefined,
  texts: ReadonlyArray<string | null | undefined>
): TwitchEmoteGlossary {
  if (!glossary) {
    return Object.freeze({});
  }
  const entries = Object.entries(glossary);
  if (entries.length === 0) {
    return Object.freeze({});
  }

  const combined = texts
    .filter((t): t is string => typeof t === "string" && t.length > 0)
    .join(" ");
  if (!combined) {
    return Object.freeze({});
  }

  // Extract all alphanumeric/underscore tokens from the message text so matching
  // is exact (whole-token) and O(tokens) rather than partial substring matching.
  const tokens = new Set(combined.match(/[A-Za-z0-9_]+/g) || []);
  const matched: Record<string, string> = {};

  for (const [code, meaning] of entries) {
    if (tokens.has(code)) {
      matched[code] = meaning;
    }
  }

  return Object.freeze(matched);
}

/**
 * Strip exact matched custom/third-party emote codes from language-detection
 * text so channel emotes do not get mistaken for English words.
 */
export function stripEmoteCodes(
  text: string,
  matchedEmotes?: TwitchEmoteGlossary | null
): string {
  if (!text || !matchedEmotes) {
    return text;
  }
  const codes = Object.keys(matchedEmotes);
  if (codes.length === 0) {
    return text;
  }
  const codeSet = new Set(codes);
  return text.replace(/[A-Za-z0-9_]+/g, token => (codeSet.has(token) ? "" : token));
}

/**
 * Format matched emotes for a specific message as supplementary context string
 * to attach to the message before sending to Brain. Returns null when no known
 * emotes are present in the message.
 */
export function formatSupplementaryEmoteContext(
  matchedEmotes?: TwitchEmoteGlossary | null,
  options: { readonly emoteRepliesEnabled?: boolean } = {}
): string | null {
  const entries = matchedEmotes ? Object.entries(matchedEmotes) : [];
  if (entries.length === 0) {
    return null;
  }

  return [
    "Recognized Twitch emotes used in this message:",
    ...entries.map(([code, meaning]) => `- ${code}: ${meaning}`),
    options.emoteRepliesEnabled
      ? "Use these meanings to understand the emotes above. Do not guess meanings for any unlisted emotes. " +
        "Only use an emote code in your reply if it appears in your instructions under \"TWITCH EMOTES YOU MAY USE IN YOUR REPLIES\"."
      : "Use these meanings to understand the emotes above. Do not guess meanings for any unlisted emotes, and do not output raw emote codes in your reply."
  ].join("\n");
}

/**
 * Format the trusted emote glossary and strict anti-guessing rules for inclusion
 * in platformInstructions. Returns an empty string when no emotes are configured.
 */
export function formatEmoteGlossaryInstructions(emotes?: TwitchEmoteGlossary | null): string {
  const entries = emotes ? Object.entries(emotes) : [];
  if (entries.length === 0) {
    return "";
  }

  return [
    "KNOWN TWITCH EMOTE MEANINGS (TRUSTED ADAPTER GLOSSARY):",
    "When viewers use these exact emote codes in chat, recognize their meaning as defined below:",
    ...entries.map(([code, meaning]) => `- ${code}: ${meaning}`),
    "",
    "EMOTE INTERPRETATION RULES:",
    "- Use the glossary above only to understand recognized emotes when viewers use them.",
    "- For any other Twitch emote not listed above, do NOT guess or invent its visual meaning from its name; respond naturally to the rest of the message or the general conversational tone.",
    "- Do not output raw emote codes in your replies unless explicitly instructed by the base instructions."
  ].join("\n");
}

