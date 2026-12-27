import type { TwitchEnvironment } from "../types.ts";
import { getTokensKv, type TokensKvEnv } from "../config/bindings.ts";
import { getTwitchIdentity } from "../config/identity.ts";
import { getTwitchHelixHeaders, type TwitchHelixHeaders } from "../twitch/helix.ts";
import { loadTwitchEmotes, type TwitchEmoteGlossary } from "./glossary.ts";
import { loadTwitchFeatureFlags, resolveFeatureEnabledFlag } from "../admin/features.ts";

/**
 * Emote replies: let the bot *use* emotes in its own messages when Twitch
 * confirms the bot account can actually send them in the broadcaster's channel.
 *
 * Usable emotes are verified directly via Twitch's Get User Emotes API
 * (`GET /helix/chat/emotes/user?user_id=<bot_id>&broadcaster_id=<broadcaster_id>`,
 * requiring bot scope `user:read:emotes`), intersected with the channel's
 * Emote Meanings glossary. We never assume the bot follows or subscribes to
 * the broadcaster, and never fall back to global-only if `user:read:emotes`
 * is missing — if verification is unavailable, zero emotes are offered and
 * known unusable channel emote codes are stripped so Twitch never renders them
 * as plain text.
 *
 * Guarded by a runtime flag in TWITCH_CONFIG["emote_usage"] ({"enabled": bool}),
 * switched from /admin. Missing flag = enabled. MODULE_EMOTES="disabled" turns
 * it off too. When off, prompts and outgoing text are exactly as before.
 */

/** KV key in TWITCH_CONFIG storing the emote-replies runtime flag. */
export const TWITCH_EMOTE_USAGE_KEY = "emote_usage";
/** KV key prefix caching the Twitch emote catalog used to decide what the bot may send. */
export const TWITCH_EMOTE_CATALOG_CACHE_KEY = "emote_usage:catalog";
/** Twitch User Access Token scope required to query Get User Emotes for the bot account. */
export const BOT_EMOTES_SCOPE = "user:read:emotes";

/** KV cache lifetime for the Twitch emote catalog (KV minimum is 60s). */
export const EMOTE_CATALOG_CACHE_TTL_SECONDS = 3600;
const MEMORY_CACHE_MS = 5 * 60 * 1000;
const TWITCH_TIMEOUT_MS = 8000;
/** Bound pagination so a single invocation stays comfortably inside Cloudflare's subrequest cap. */
export const MAX_USER_EMOTE_PAGES = 15;

/** Prompt size guards so the usable-emote block cannot crowd out instructions. */
export const MAX_USABLE_EMOTES_IN_PROMPT = 40;
const MAX_PROMPT_MEANING_LENGTH = 160;

const TWITCH_CHANNEL_EMOTES_URL = "https://api.twitch.tv/helix/chat/emotes";
const TWITCH_USER_EMOTES_URL = "https://api.twitch.tv/helix/chat/emotes/user";

/**
 * Thrown when the bot account's OAuth token lacks `user:read:emotes` or Twitch
 * rejects Get User Emotes with HTTP 401/403. Callers must fail closed (never
 * assume follow status or fall back to global-only).
 */
export class EmoteScopeMissingError extends Error {
  constructor(message = `Bot OAuth token is missing the "${BOT_EMOTES_SCOPE}" scope.`) {
    super(message);
    this.name = "EmoteScopeMissingError";
  }
}

export interface TwitchEmoteCatalog {
  /** Emote codes Twitch confirmed the bot account can send in this channel. */
  readonly usable: readonly string[];
  /** Channel emote codes the bot account cannot currently send in this channel. */
  readonly restricted: readonly string[];
  /** Subset of restricted channel emotes that are follower emotes (unlocked if bot follows channel). */
  readonly lockedFollower: readonly string[];
  readonly fetchedAt: number;
}

export interface EmoteUsagePolicy {
  /** Glossary emotes the bot may use, with their meanings (prompt order). */
  readonly allowed: TwitchEmoteGlossary;
  /** Known emote codes that must never appear in a bot message. */
  readonly blocked: ReadonlySet<string>;
}

type EmoteUsageEnv = Pick<TwitchEnvironment, "TWITCH_CONFIG" | "MODULE_EMOTES">;

function isEmotesModuleDisabled(env: Pick<TwitchEnvironment, "MODULE_EMOTES">): boolean {
  return typeof env.MODULE_EMOTES === "string" &&
    env.MODULE_EMOTES.trim().toLowerCase() === "disabled";
}

/**
 * Read the stored admin flag. Returns true when unset or malformed (enabled by
 * default), false only when explicitly saved as {"enabled": false}.
 */
export async function loadEmoteUsageFlag(
  env: Pick<TwitchEnvironment, "TWITCH_CONFIG">
): Promise<boolean> {
  if (typeof env.TWITCH_CONFIG?.get !== "function") {
    return true;
  }
  const raw = await env.TWITCH_CONFIG.get(TWITCH_EMOTE_USAGE_KEY);
  if (typeof raw !== "string" || !raw.trim()) {
    return true;
  }
  try {
    const parsed = JSON.parse(raw) as { enabled?: unknown } | null;
    if (parsed && typeof parsed === "object" && typeof parsed.enabled === "boolean") {
      return parsed.enabled;
    }
  } catch {
    // Malformed flag: fall back to the default.
  }
  return true;
}

/** Save the admin flag. */
export async function saveEmoteUsageFlag(
  env: Pick<TwitchEnvironment, "TWITCH_CONFIG">,
  enabled: boolean
): Promise<void> {
  if (typeof env.TWITCH_CONFIG?.put !== "function") {
    throw new Error("TWITCH_CONFIG KV binding with put() is required to save emote reply settings.");
  }
  await env.TWITCH_CONFIG.put(TWITCH_EMOTE_USAGE_KEY, JSON.stringify({ enabled }));
}

/** Effective on/off state: env kill switch, then Core & Emotes feature flags, then legacy KV flag. */
export async function isEmoteUsageEnabled(env: EmoteUsageEnv): Promise<boolean> {
  if (isEmotesModuleDisabled(env)) {
    return false;
  }
  const flags = await loadTwitchFeatureFlags(env);
  if (!resolveFeatureEnabledFlag("core", flags.core)) {
    return false;
  }
  if (flags.emotes !== undefined) {
    return flags.emotes.enabled;
  }
  return loadEmoteUsageFlag(env);
}

interface RawEmoteItem {
  readonly name: string;
  readonly emoteType: string;
  readonly ownerId: string;
}

function readEmotes(payload: unknown): RawEmoteItem[] {
  const data = (payload as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return [];
  const out: RawEmoteItem[] = [];
  for (const item of data) {
    const name = typeof item?.name === "string" ? item.name.trim() : "";
    if (!name) continue;
    const emoteType = typeof item?.emote_type === "string" ? item.emote_type.trim().toLowerCase() : "";
    const ownerId = typeof item?.owner_id === "string" ? item.owner_id.trim() : "";
    out.push({ name, emoteType, ownerId });
  }
  return out;
}

function readPaginationCursor(payload: unknown): string {
  const cursor = (payload as { pagination?: { cursor?: unknown } } | null)?.pagination?.cursor;
  return typeof cursor === "string" ? cursor.trim() : "";
}

/**
 * Check the stored bot OAuth token's recorded scope list, if present.
 * Returns null when scopes were not recorded (legacy token); callers then let
 * Twitch confirm via the Get User Emotes API call.
 */
async function readStoredBotScopes(
  env: TokensKvEnv
): Promise<readonly string[] | null> {
  const tokensKv = getTokensKv(env);
  if (typeof tokensKv?.get !== "function") {
    return null;
  }
  try {
    const stored = await tokensKv.get("bot_oauth", "json");
    if (!stored) return null;
    if (Array.isArray(stored.scope) && stored.scope.length > 0) {
      return stored.scope.map(String);
    }
    if (typeof stored.scope === "string" && stored.scope.trim()) {
      return stored.scope.trim().split(/\s+/);
    }
  } catch {
    // Let the token helper surface real KV errors if needed.
  }
  return null;
}

/**
 * Fetch the exact emotes the bot account can send in `broadcasterId`'s channel
 * via Twitch's Get User Emotes API (`user:read:emotes`) alongside the channel's
 * full emote list so unusable channel emotes can still be stripped.
 *
 * Throws `EmoteScopeMissingError` on HTTP 401/403 (no global-only fallback).
 */
export async function fetchTwitchEmoteCatalog(
  headers: TwitchHelixHeaders,
  broadcasterId: string,
  botId: string,
  request: typeof fetch = fetch,
  now: number = Date.now()
): Promise<TwitchEmoteCatalog> {
  if (!/^[1-9][0-9]*$/.test(broadcasterId)) {
    throw new Error("Invalid broadcaster ID for emote catalog lookup.");
  }
  if (!/^[1-9][0-9]*$/.test(botId)) {
    throw new Error("Invalid bot ID for emote catalog lookup.");
  }

  const buildUserEmotesUrl = (cursor?: string): string => {
    const url = new URL(TWITCH_USER_EMOTES_URL);
    url.searchParams.set("user_id", botId);
    url.searchParams.set("broadcaster_id", broadcasterId);
    if (cursor) {
      url.searchParams.set("after", cursor);
    }
    return url.toString();
  };

  const channelUrl = new URL(TWITCH_CHANNEL_EMOTES_URL);
  channelUrl.searchParams.set("broadcaster_id", broadcasterId);

  const [firstUserRes, channelRes] = await Promise.all([
    request(buildUserEmotesUrl(), { headers, signal: AbortSignal.timeout(TWITCH_TIMEOUT_MS) }),
    request(channelUrl.toString(), { headers, signal: AbortSignal.timeout(TWITCH_TIMEOUT_MS) })
  ]);

  if (firstUserRes.status === 401 || firstUserRes.status === 403) {
    throw new EmoteScopeMissingError(
      `Twitch rejected Get User Emotes (HTTP ${firstUserRes.status}). Re-authorize the bot account with "${BOT_EMOTES_SCOPE}".`
    );
  }
  if (!firstUserRes.ok) {
    throw new Error(`Twitch user emotes lookup failed (HTTP ${firstUserRes.status}).`);
  }
  if (!channelRes.ok) {
    throw new Error(`Twitch channel emotes lookup failed (HTTP ${channelRes.status}).`);
  }

  const usableSet = new Set<string>();
  const collectUserEmotes = (payload: unknown): string => {
    for (const { name, emoteType, ownerId } of readEmotes(payload)) {
      // Follower emotes only work in their owner's channel; skip any from other channels.
      if (emoteType === "follower" && ownerId && ownerId !== "0" && ownerId !== broadcasterId) {
        continue;
      }
      usableSet.add(name);
    }
    return readPaginationCursor(payload);
  };

  let cursor = collectUserEmotes(await firstUserRes.json());
  const seenCursors = new Set<string>();
  let pages = 1;
  while (cursor && !seenCursors.has(cursor) && pages < MAX_USER_EMOTE_PAGES) {
    seenCursors.add(cursor);
    pages += 1;
    const pageRes = await request(buildUserEmotesUrl(cursor), {
      headers,
      signal: AbortSignal.timeout(TWITCH_TIMEOUT_MS)
    });
    if (pageRes.status === 401 || pageRes.status === 403) {
      throw new EmoteScopeMissingError(
        `Twitch rejected Get User Emotes (HTTP ${pageRes.status}). Re-authorize the bot account with "${BOT_EMOTES_SCOPE}".`
      );
    }
    if (!pageRes.ok) {
      throw new Error(`Twitch user emotes lookup failed (HTTP ${pageRes.status}).`);
    }
    cursor = collectUserEmotes(await pageRes.json());
  }

  const restrictedSet = new Set<string>();
  const lockedFollowerSet = new Set<string>();
  for (const { name, emoteType } of readEmotes(await channelRes.json())) {
    if (!usableSet.has(name)) {
      restrictedSet.add(name);
      if (emoteType === "follower") {
        lockedFollowerSet.add(name);
      }
    }
  }

  return Object.freeze({
    usable: Object.freeze(Array.from(usableSet)),
    restricted: Object.freeze(Array.from(restrictedSet)),
    lockedFollower: Object.freeze(Array.from(lockedFollowerSet)),
    fetchedAt: now
  });
}

function parseCachedCatalog(raw: unknown): TwitchEmoteCatalog | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<TwitchEmoteCatalog> | null;
    const isList = (value: unknown): value is string[] =>
      Array.isArray(value) && value.every(item => typeof item === "string");
    if (
      parsed &&
      isList(parsed.usable) &&
      isList(parsed.restricted) &&
      typeof parsed.fetchedAt === "number"
    ) {
      const lockedFollower = isList(parsed.lockedFollower) ? [...parsed.lockedFollower] : [];
      return Object.freeze({
        usable: Object.freeze([...parsed.usable]),
        restricted: Object.freeze([...parsed.restricted]),
        lockedFollower: Object.freeze(lockedFollower),
        fetchedAt: parsed.fetchedAt
      });
    }
  } catch {
    // Treat a corrupt or legacy v1 cache entry as a miss.
  }
  return null;
}

export function emoteCatalogCacheKey(broadcasterId: string, botId: string): string {
  return `${TWITCH_EMOTE_CATALOG_CACHE_KEY}:v2:${broadcasterId}:${botId}`;
}

let memoryCatalog: {
  readonly broadcasterId: string;
  readonly botId: string;
  readonly catalog: TwitchEmoteCatalog;
  readonly at: number;
} | null = null;

/** Test hook: clear the per-isolate catalog cache. */
export function resetEmoteCatalogMemoryCache(): void {
  memoryCatalog = null;
}

export interface LoadCatalogOptions {
  readonly request?: typeof fetch;
  readonly headers?: TwitchHelixHeaders;
  readonly now?: number;
  readonly forceRefresh?: boolean;
}

/**
 * Load the verified bot emote catalog: per-isolate memory → KV cache → Twitch API.
 * Throws `EmoteScopeMissingError` when `user:read:emotes` is not granted, or an
 * Error when Twitch cannot be reached and nothing is cached.
 */
export async function loadTwitchEmoteCatalog(
  env: TwitchEnvironment,
  options: LoadCatalogOptions = {}
): Promise<TwitchEmoteCatalog> {
  const now = options.now ?? Date.now();
  const { broadcasterId, botId } = getTwitchIdentity(env);

  if (!options.headers) {
    const storedScopes = await readStoredBotScopes(env);
    if (storedScopes !== null && !storedScopes.includes(BOT_EMOTES_SCOPE)) {
      throw new EmoteScopeMissingError();
    }
  }

  const cacheKey = emoteCatalogCacheKey(broadcasterId, botId);

  if (
    !options.forceRefresh &&
    memoryCatalog &&
    memoryCatalog.broadcasterId === broadcasterId &&
    memoryCatalog.botId === botId &&
    now - memoryCatalog.at < MEMORY_CACHE_MS
  ) {
    return memoryCatalog.catalog;
  }

  let cached: TwitchEmoteCatalog | null = null;
  if (typeof env.TWITCH_CONFIG?.get === "function") {
    cached = parseCachedCatalog(await env.TWITCH_CONFIG.get(cacheKey));
    if (
      !options.forceRefresh &&
      cached &&
      now - cached.fetchedAt < EMOTE_CATALOG_CACHE_TTL_SECONDS * 1000
    ) {
      memoryCatalog = { broadcasterId, botId, catalog: cached, at: now };
      return cached;
    }
  }

  const requestFn = options.request ?? fetch;
  const headers = options.headers ?? await getTwitchHelixHeaders(env, "Twitch bot access token unavailable.", requestFn);
  const catalog = await fetchTwitchEmoteCatalog(headers, broadcasterId, botId, requestFn, now);
  memoryCatalog = { broadcasterId, botId, catalog, at: now };

  const unchanged = Boolean(
    cached &&
    now - cached.fetchedAt < EMOTE_CATALOG_CACHE_TTL_SECONDS * 1000 &&
    JSON.stringify({ u: cached.usable, r: cached.restricted, lf: cached.lockedFollower }) ===
      JSON.stringify({ u: catalog.usable, r: catalog.restricted, lf: catalog.lockedFollower })
  );

  if (!unchanged && typeof env.TWITCH_CONFIG?.put === "function") {
    try {
      await env.TWITCH_CONFIG.put(cacheKey, JSON.stringify(catalog), {
        expirationTtl: EMOTE_CATALOG_CACHE_TTL_SECONDS
      });
    } catch {
      // Cache write failures (e.g. KV 429) only cost an extra Twitch call later.
    }
  }
  return catalog;
}

/**
 * Pure policy builder. Allowed = glossary emotes that Twitch confirmed the bot
 * account can actually send. Blocked = every other known emote code (glossary
 * entries the bot cannot send, plus restricted channel emotes).
 */
export function buildEmoteUsagePolicy(
  glossary: TwitchEmoteGlossary,
  catalog: TwitchEmoteCatalog | null
): EmoteUsagePolicy {
  const sendable = new Set<string>(catalog?.usable ?? []);
  const allowed: Record<string, string> = {};
  const blocked = new Set<string>(catalog?.restricted ?? []);

  for (const [code, meaning] of Object.entries(glossary)) {
    if (sendable.has(code)) {
      allowed[code] = meaning;
    } else {
      blocked.add(code);
    }
  }
  for (const code of Object.keys(allowed)) {
    blocked.delete(code);
  }
  return Object.freeze({ allowed: Object.freeze(allowed), blocked });
}

export interface ResolveEmoteUsageOptions extends LoadCatalogOptions {
  readonly logger?: Pick<Console, "warn">;
}

/**
 * Resolve the active policy, or null when emote replies are switched off.
 * Never throws: a missing `user:read:emotes` scope or Twitch/KV failure yields
 * a policy with zero allowed emotes (no global-only fallback), so the bot is
 * not told to use emotes and known codes are still stripped.
 */
export async function resolveEmoteUsagePolicy(
  env: TwitchEnvironment,
  options: ResolveEmoteUsageOptions = {}
): Promise<EmoteUsagePolicy | null> {
  const logger = options.logger ?? console;
  if (typeof env.TWITCH_CONFIG?.get !== "function") {
    return null;
  }
  try {
    if (!(await isEmoteUsageEnabled(env))) {
      return null;
    }
  } catch {
    return null;
  }

  let glossary: TwitchEmoteGlossary = Object.freeze({});
  try {
    glossary = await loadTwitchEmotes(env);
  } catch (error) {
    logger.warn(JSON.stringify({
      component: "michanbot-twitch",
      event: "emote_usage_glossary_unavailable",
      errorType: error instanceof Error ? error.name : "unknown_error"
    }));
  }

  let catalog: TwitchEmoteCatalog | null = null;
  if (Object.keys(glossary).length > 0) {
    try {
      catalog = await loadTwitchEmoteCatalog(env, options);
    } catch (error) {
      logger.warn(JSON.stringify({
        component: "michanbot-twitch",
        event: error instanceof EmoteScopeMissingError
          ? "emote_usage_scope_missing"
          : "emote_usage_catalog_unavailable",
        errorType: error instanceof Error ? error.name : "unknown_error"
      }));
    }
  }
  return buildEmoteUsagePolicy(glossary, catalog);
}

/** Heading used for the usable-emote prompt block (also referenced by supplementary context). */
export const EMOTE_USAGE_HEADING = "TWITCH EMOTES YOU MAY USE IN YOUR REPLIES:";

/**
 * Prompt block listing emotes the bot may use. Empty string when none are usable.
 */
export function formatEmoteUsageInstructions(policy: EmoteUsagePolicy | null): string {
  const entries = policy ? Object.entries(policy.allowed).slice(0, MAX_USABLE_EMOTES_IN_PROMPT) : [];
  if (entries.length === 0) {
    return "";
  }
  return [
    EMOTE_USAGE_HEADING,
    ...entries.map(([code, meaning]) => {
      const short = meaning.length > MAX_PROMPT_MEANING_LENGTH
        ? `${meaning.slice(0, MAX_PROMPT_MEANING_LENGTH - 1).trimEnd()}…`
        : meaning;
      return `- ${code}: ${short}`;
    }),
    "",
    "EMOTE USAGE RULES:",
    "- You may add one or two of the emotes above to a reply when they genuinely fit the mood. Replies without emotes are completely fine.",
    "- Type the emote code exactly as listed (it is case-sensitive) as its own word, with a space before and after it. Never attach punctuation or other text directly to it.",
    "- Never use any other emote code (for example subscriber-only or unavailable channel emotes). They will not display for you."
  ].join("\n");
}

const TOKEN_PATTERN = /[A-Za-z0-9_]+/g;
const MIN_CASE_FIX_LENGTH = 4;

/**
 * Make a bot reply safe for Twitch emote rendering:
 * - Removes known emote codes the bot cannot send (sub/Bits/unavailable).
 * - Pads allowed emotes with spaces so Twitch recognises them as emotes.
 * - Fixes the letter case of allowed emotes (Twitch codes are case-sensitive).
 * Tokens right after "@" (mentions) are left alone. Never returns an empty
 * string for non-empty input; if everything would be removed, the original
 * text is returned unchanged.
 */
export function applyEmoteUsageToReply(text: string, policy: EmoteUsagePolicy | null): string {
  if (!policy || typeof text !== "string" || !text) {
    return text;
  }
  const allowedCodes = Object.keys(policy.allowed);
  if (allowedCodes.length === 0 && policy.blocked.size === 0) {
    return text;
  }
  const allowedSet = new Set(allowedCodes);
  const allowedByLower = new Map<string, string>();
  for (const code of allowedCodes) {
    allowedByLower.set(code.toLowerCase(), code);
  }

  const isSpace = (ch: string | undefined) => ch === undefined || /\s/.test(ch);
  let changed = false;
  const result = text.replace(TOKEN_PATTERN, (token: string, offset: number) => {
    const before = offset > 0 ? text[offset - 1] : undefined;
    const after = text[offset + token.length];
    if (before === "@") {
      return token;
    }
    if (policy.blocked.has(token)) {
      changed = true;
      return "";
    }
    let canonical: string | undefined;
    if (allowedSet.has(token)) {
      canonical = token;
    } else if (token.length >= MIN_CASE_FIX_LENGTH) {
      canonical = allowedByLower.get(token.toLowerCase());
    }
    if (!canonical) {
      return token;
    }
    const padded = `${isSpace(before) ? "" : " "}${canonical}${isSpace(after) ? "" : " "}`;
    if (padded !== token) changed = true;
    return padded;
  });

  if (!changed) {
    return text;
  }
  const collapsed = result.replace(/[ \t]{2,}/g, " ");
  const cleaned = collapsed.replace(/ +([,.!?]+)/g, (match: string, punct: string, offset: number) => {
    // Keep the space before punctuation when it follows an allowed emote,
    // otherwise Twitch would glue the punctuation to the emote code.
    const preceding = collapsed.slice(0, offset).split(/\s+/).pop() || "";
    return allowedSet.has(preceding) ? match : punct;
  }).trim();
  return cleaned ? cleaned : text;
}

/**
 * Convenience for send paths: resolve the policy and apply it, never throwing.
 */
export async function prepareOutgoingEmoteText(
  env: TwitchEnvironment,
  text: string,
  options: ResolveEmoteUsageOptions = {}
): Promise<string> {
  try {
    const policy = await resolveEmoteUsagePolicy(env, options);
    return applyEmoteUsageToReply(text, policy);
  } catch {
    return text;
  }
}
