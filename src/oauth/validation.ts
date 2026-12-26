import type { OAuthTokenData, TwitchEnvironment } from "../types.ts";
import type { OAuthExchange, ValidatedIdentity } from "./types.ts";
import { CONFIG } from "../config.ts";
import { getTwitchIdentity } from "../config/identity.ts";

/** KV key in MICHANBOT_TOKENS storing the bot account OAuth token. */
export const BOT_OAUTH_TOKEN_KEY = "bot_oauth";
/** KV key in MICHANBOT_TOKENS storing the broadcaster's read-only Channel Points token. */
export const BROADCASTER_REDEMPTIONS_TOKEN_KEY = "broadcaster_redemptions_oauth";
/** Read-only Twitch scope required to read custom Channel Points rewards and redemptions. */
export const BROADCASTER_REDEMPTIONS_SCOPE = "channel:read:redemptions";
/** Non-secret KV key in MICHANBOT_TOKENS recording periodic OAuth validation state. */
export const OAUTH_VALIDATION_STATUS_KEY = "oauth_validation_status";
/** Non-secret KV key in TWITCH_CONFIG recording broadcaster EventSub scope grant timestamps. */
export const TWITCH_BROADCASTER_GRANTS_KEY = "broadcaster_grants";

export const TWITCH_VALIDATE_URL = "https://id.twitch.tv/oauth2/validate";
export const TWITCH_TOKEN_URL = "https://id.twitch.tv/oauth2/token";

/**
 * Twitch requires third-party apps holding OAuth sessions to call /oauth2/validate
 * on initial authorization and at least hourly thereafter.
 * Validating every 55 minutes on 5-minute cron ticks guarantees <= 60 minutes
 * between validations while keeping KV usage low on Cloudflare's Free plan.
 */
export const OAUTH_VALIDATION_INTERVAL_MS = 55 * 60 * 1000;
export const OAUTH_VALIDATION_RETRY_MS = 10 * 60 * 1000;
export const OAUTH_VALIDATION_CRON_STEP_MINUTES = 5;
/**
 * Scheduled validation refreshes slightly ahead of on-demand token helpers
 * (10 min vs 5 min before expiry) so rotated credentials have time to
 * propagate across Cloudflare KV edge caches before hot-path refreshes trigger.
 */
export const OAUTH_SCHEDULED_REFRESH_BUFFER_MS = CONFIG.tokenRefreshBufferMs + 5 * 60 * 1000;

const TWITCH_OAUTH_TIMEOUT_MS = 8000;
const REQUIRED_BOT_VALIDATION_SCOPES = ["user:read:chat", "user:write:chat", "user:bot"] as const;

export type OAuthTokenRole = "bot" | "broadcasterRedemptions";
export type OAuthValidationState = "valid" | "revoked" | "unverifiable" | "missing";

export type OAuthTokenSnapshot = Pick<
  OAuthTokenData,
  "access_token" | "refresh_token" | "expires_at" | "validated_at"
>;

export interface OAuthValidationEntry {
  readonly status: OAuthValidationState;
  readonly reason: string | null;
  readonly checkedAt: number | null;
  readonly lastValidAt: number | null;
  readonly userId: string | null;
}

export interface OAuthValidationStatusSnapshot {
  readonly bot: OAuthValidationEntry;
  readonly broadcasterRedemptions: OAuthValidationEntry;
}

export type TwitchTokenValidateOutcome =
  | {
      readonly kind: "valid";
      readonly clientId: string | null;
      readonly userId: string | null;
      readonly login: string | null;
      readonly scopes: readonly string[];
      readonly expiresIn: number | null;
    }
  | { readonly kind: "invalid_token"; readonly status: 401 }
  | {
      readonly kind: "unverifiable";
      readonly reason: "upstream_http_error" | "network_error" | "invalid_response";
      readonly status?: number;
    };

export type RefreshFailureClassification =
  | { readonly kind: "revoked"; readonly reason: "authorization_revoked"; readonly status: number }
  | {
      readonly kind: "unverifiable";
      readonly reason: "invalid_client_credentials" | "upstream_http_error";
      readonly status: number;
    };

export type OAuthTokenRefreshOutcome =
  | { readonly kind: "ok"; readonly exchange: OAuthExchange }
  | RefreshFailureClassification
  | {
      readonly kind: "unverifiable";
      readonly reason: "missing_client_credentials" | "network_error" | "invalid_response";
    };

export interface RevokeStoredOAuthTokenOptions {
  now?: number;
  previousEntry?: OAuthValidationEntry;
  persistStatus?: boolean;
  /**
   * Snapshot of the credential that failed validation or refresh.
   * When supplied, KV is re-checked before deletion so stale concurrent
   * failures never delete or mark revoked a newer stored credential.
   */
  expectedToken?: OAuthTokenSnapshot | null;
  /** Timestamp (ms) when `expectedToken` was read from KV. */
  observedAt?: number;
}

export type ConditionalRevokeResult =
  | { readonly revoked: true; readonly entry: OAuthValidationEntry }
  | {
      readonly revoked: false;
      readonly reason: "superseded_token" | "missing_token" | "newer_validation_status" | "kv_read_error";
      readonly currentToken: OAuthTokenData | null;
      readonly currentEntry: OAuthValidationEntry;
    };

export type ConditionalWriteResult =
  | { readonly written: true; readonly token: OAuthTokenData }
  | {
      readonly written: false;
      readonly reason: "superseded_token" | "kv_unavailable" | "kv_error";
      readonly currentToken: OAuthTokenData | null;
    };

export interface TokenMaintenanceResult {
  readonly role: OAuthTokenRole;
  readonly tokenKey: string;
  readonly outcome: "valid" | "refreshed" | "revoked" | "unverifiable" | "missing";
  readonly reason: string | null;
  readonly entry: OAuthValidationEntry;
  readonly superseded?: boolean;
}

export interface ScheduledOAuthValidationResult {
  readonly checked: boolean;
  readonly skipped: boolean;
  readonly reason?: string;
  readonly results?: readonly TokenMaintenanceResult[];
}

const EMPTY_ENTRY: OAuthValidationEntry = Object.freeze({
  status: "missing",
  reason: null,
  checkedAt: null,
  lastValidAt: null,
  userId: null
});

function oauthLog(
  event: string,
  fields: Record<string, string | number | boolean | null | undefined>,
  isError = false
): void {
  const payload: Record<string, unknown> = {
    component: "michanbot-twitch",
    event
  };
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) {
      payload[key] = value;
    }
  }
  const line = JSON.stringify(payload);
  if (isError) {
    console.error(line);
  } else {
    console.log(line);
  }
}

export function parseStoredScopes(scope: unknown): string[] {
  if (Array.isArray(scope)) {
    return scope.map(String).map(item => item.trim()).filter(Boolean);
  }
  if (typeof scope === "string" && scope.trim()) {
    return scope.trim().split(/\s+/).filter(Boolean);
  }
  return [];
}

function normalizeValidationEntry(raw: unknown): OAuthValidationEntry {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return EMPTY_ENTRY;
  }
  const obj = raw as Record<string, unknown>;
  const status = obj.status;
  if (
    status !== "valid" &&
    status !== "revoked" &&
    status !== "unverifiable" &&
    status !== "missing"
  ) {
    return EMPTY_ENTRY;
  }
  return Object.freeze({
    status,
    reason: typeof obj.reason === "string" && obj.reason.trim() ? obj.reason.trim() : null,
    checkedAt: typeof obj.checkedAt === "number" && Number.isFinite(obj.checkedAt) ? obj.checkedAt : null,
    lastValidAt: typeof obj.lastValidAt === "number" && Number.isFinite(obj.lastValidAt) ? obj.lastValidAt : null,
    userId: typeof obj.userId === "string" && obj.userId.trim() ? obj.userId.trim() : null
  });
}

export async function loadOAuthValidationStatus(
  env: Pick<TwitchEnvironment, "MICHANBOT_TOKENS">
): Promise<OAuthValidationStatusSnapshot> {
  if (typeof env.MICHANBOT_TOKENS?.get !== "function") {
    return Object.freeze({ bot: EMPTY_ENTRY, broadcasterRedemptions: EMPTY_ENTRY });
  }
  try {
    const raw = await env.MICHANBOT_TOKENS.get(OAUTH_VALIDATION_STATUS_KEY);
    if (typeof raw !== "string" || !raw.trim()) {
      return Object.freeze({ bot: EMPTY_ENTRY, broadcasterRedemptions: EMPTY_ENTRY });
    }
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return Object.freeze({ bot: EMPTY_ENTRY, broadcasterRedemptions: EMPTY_ENTRY });
    }
    return Object.freeze({
      bot: normalizeValidationEntry(parsed.bot),
      broadcasterRedemptions: normalizeValidationEntry(parsed.broadcasterRedemptions)
    });
  } catch {
    return Object.freeze({ bot: EMPTY_ENTRY, broadcasterRedemptions: EMPTY_ENTRY });
  }
}

async function writeOAuthValidationStatus(
  env: Pick<TwitchEnvironment, "MICHANBOT_TOKENS">,
  snapshot: OAuthValidationStatusSnapshot
): Promise<void> {
  if (typeof env.MICHANBOT_TOKENS?.put !== "function") {
    return;
  }
  try {
    await env.MICHANBOT_TOKENS.put(OAUTH_VALIDATION_STATUS_KEY, JSON.stringify(snapshot));
  } catch {
    // Non-fatal: never block token flow or crash scheduled execution on status write errors.
  }
}

export async function recordOAuthValidationEntry(
  env: Pick<TwitchEnvironment, "MICHANBOT_TOKENS">,
  role: OAuthTokenRole,
  entry: OAuthValidationEntry
): Promise<void> {
  const current = await loadOAuthValidationStatus(env);
  const next: OAuthValidationStatusSnapshot = Object.freeze({
    bot: role === "bot" ? entry : current.bot,
    broadcasterRedemptions: role === "broadcasterRedemptions" ? entry : current.broadcasterRedemptions
  });
  await writeOAuthValidationStatus(env, next);
}

/**
 * Classify a non-2xx response from POST https://id.twitch.tv/oauth2/token
 * without ever exposing tokens or raw provider response text in logs/errors.
 */
export async function classifyRefreshFailure(
  response: Response
): Promise<RefreshFailureClassification> {
  const status = response.status;
  if (status === 400 || status === 401) {
    let message = "";
    try {
      const body = await response.json() as { message?: unknown };
      if (typeof body?.message === "string") {
        message = body.message.toLowerCase();
      }
    } catch {
      // Non-JSON error body.
    }
    if (
      message.includes("invalid client") ||
      message.includes("client_id") ||
      message.includes("client secret")
    ) {
      return {
        kind: "unverifiable",
        reason: "invalid_client_credentials",
        status
      };
    }
    return {
      kind: "revoked",
      reason: "authorization_revoked",
      status
    };
  }
  return {
    kind: "unverifiable",
    reason: "upstream_http_error",
    status
  };
}

/**
 * Call Twitch's official token validation endpoint:
 * GET https://id.twitch.tv/oauth2/validate (Authorization: OAuth <token>).
 */
export async function validateTwitchAccessToken(
  accessToken: string,
  request: typeof fetch = fetch
): Promise<TwitchTokenValidateOutcome> {
  let response: Response;
  try {
    response = await request(TWITCH_VALIDATE_URL, {
      method: "GET",
      headers: {
        Authorization: `OAuth ${accessToken}`
      },
      signal: AbortSignal.timeout(TWITCH_OAUTH_TIMEOUT_MS)
    });
  } catch {
    return { kind: "unverifiable", reason: "network_error" };
  }

  if (response.status === 401) {
    return { kind: "invalid_token", status: 401 };
  }

  if (!response.ok) {
    return {
      kind: "unverifiable",
      reason: "upstream_http_error",
      status: response.status
    };
  }

  try {
    const payload = await response.json() as ValidatedIdentity;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return { kind: "unverifiable", reason: "invalid_response" };
    }
    return {
      kind: "valid",
      clientId: typeof payload.client_id === "string" && payload.client_id.trim() ? payload.client_id.trim() : null,
      userId: typeof payload.user_id === "string" && payload.user_id.trim() ? payload.user_id.trim() : null,
      login: typeof payload.login === "string" && payload.login.trim() ? payload.login.trim().toLowerCase() : null,
      scopes: parseStoredScopes(payload.scopes),
      expiresIn: typeof payload.expires_in === "number" && Number.isFinite(payload.expires_in) && payload.expires_in >= 0
        ? payload.expires_in
        : null
    };
  } catch {
    return { kind: "unverifiable", reason: "invalid_response" };
  }
}

function normalizeOptionalString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function getOAuthTokenKey(role: OAuthTokenRole): string {
  return role === "bot" ? BOT_OAUTH_TOKEN_KEY : BROADCASTER_REDEMPTIONS_TOKEN_KEY;
}

export function hasValidTokenExpiry<T extends Pick<OAuthTokenData, "expires_at">>(
  token: T | null | undefined
): token is T & { expires_at: number } {
  return (
    typeof token?.expires_at === "number" &&
    Number.isFinite(token.expires_at) &&
    token.expires_at > 0
  );
}

/**
 * Compare a freshly read KV token record against an earlier snapshot to detect
 * whether a concurrent refresh or reauthorization already replaced it.
 */
export function isSameOAuthTokenRecord(
  current: OAuthTokenData | null | undefined,
  expected: Pick<OAuthTokenData, "access_token" | "refresh_token"> | null | undefined
): boolean {
  if (!current || !expected) {
    return false;
  }
  const expectedAccess = normalizeOptionalString(expected.access_token);
  const expectedRefresh = normalizeOptionalString(expected.refresh_token);
  const currentAccess = normalizeOptionalString(current.access_token);
  const currentRefresh = normalizeOptionalString(current.refresh_token);
  if (!expectedAccess && !expectedRefresh) {
    return false;
  }
  if (expectedAccess && currentAccess !== expectedAccess) {
    return false;
  }
  if (expectedRefresh && currentRefresh !== expectedRefresh) {
    return false;
  }
  return true;
}

export async function readStoredOAuthToken(
  env: Pick<TwitchEnvironment, "MICHANBOT_TOKENS">,
  tokenKey: string
): Promise<OAuthTokenData | null> {
  if (typeof env.MICHANBOT_TOKENS?.get !== "function") {
    return null;
  }
  const raw = await env.MICHANBOT_TOKENS.get(tokenKey, "json");
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  return raw;
}

/**
 * Persist a refreshed or metadata-synced token record only if KV still holds
 * the exact token snapshot we started from, preventing stale refreshes or
 * validations from overwriting newer concurrent refreshes or reauthorizations.
 */
export async function writeStoredOAuthTokenIfUnchanged(
  env: Pick<TwitchEnvironment, "MICHANBOT_TOKENS">,
  tokenKey: string,
  expectedToken: Pick<OAuthTokenData, "access_token" | "refresh_token">,
  nextToken: OAuthTokenData
): Promise<ConditionalWriteResult> {
  if (typeof env.MICHANBOT_TOKENS?.put !== "function") {
    return { written: false, reason: "kv_unavailable", currentToken: null };
  }
  if (typeof env.MICHANBOT_TOKENS?.get === "function") {
    try {
      const latest = await readStoredOAuthToken(env, tokenKey);
      if (!latest || !isSameOAuthTokenRecord(latest, expectedToken)) {
        oauthLog("oauth_token_write_skipped_stale", {
          tokenKey,
          hasCurrent: Boolean(latest)
        });
        return { written: false, reason: "superseded_token", currentToken: latest };
      }
    } catch {
      return { written: false, reason: "kv_error", currentToken: null };
    }
  }
  try {
    await env.MICHANBOT_TOKENS.put(tokenKey, JSON.stringify(nextToken));
    return { written: true, token: nextToken };
  } catch {
    return { written: false, reason: "kv_error", currentToken: null };
  }
}

function hasNewerValidStatusForToken(
  entry: OAuthValidationEntry,
  expectedToken: OAuthTokenSnapshot,
  reason: string,
  observedAt?: number
): boolean {
  if (entry.status !== "valid" || entry.lastValidAt === null) {
    return false;
  }
  if (typeof observedAt === "number" && Number.isFinite(observedAt) && entry.lastValidAt > observedAt) {
    return true;
  }
  // Even if our local KV edge cache still returned an expired token record,
  // a valid status recorded at or after that token's refresh threshold proves
  // another PoP already validated a newer credential.
  if (
    reason === "authorization_revoked" &&
    hasValidTokenExpiry(expectedToken) &&
    entry.lastValidAt >= expectedToken.expires_at - CONFIG.tokenRefreshBufferMs &&
    (
      typeof expectedToken.validated_at !== "number" ||
      !Number.isFinite(expectedToken.validated_at) ||
      entry.lastValidAt > expectedToken.validated_at
    )
  ) {
    return true;
  }
  return false;
}

function validationEntriesEqual(a: OAuthValidationEntry, b: OAuthValidationEntry): boolean {
  return (
    a.status === b.status &&
    a.reason === b.reason &&
    a.checkedAt === b.checkedAt &&
    a.lastValidAt === b.lastValidAt &&
    a.userId === b.userId
  );
}

function selectFresherStatusEntry(
  latest: OAuthValidationEntry,
  candidate: OAuthValidationEntry | null,
  superseded: boolean
): OAuthValidationEntry {
  if (!candidate) {
    return latest;
  }
  if (superseded) {
    return latest.status !== "missing" || latest.checkedAt !== null ? latest : candidate;
  }
  if (
    latest.checkedAt !== null &&
    (candidate.checkedAt === null || latest.checkedAt > candidate.checkedAt)
  ) {
    return latest;
  }
  return candidate;
}

async function recordValidationEntryIfFresher(
  env: Pick<TwitchEnvironment, "MICHANBOT_TOKENS">,
  role: OAuthTokenRole,
  entry: OAuthValidationEntry
): Promise<OAuthValidationEntry> {
  const latest = await loadOAuthValidationStatus(env);
  const currentEntry = latest[role];
  const chosen = selectFresherStatusEntry(currentEntry, entry, false);
  if (validationEntriesEqual(chosen, currentEntry)) {
    return currentEntry;
  }
  await writeOAuthValidationStatus(env, Object.freeze({
    bot: role === "bot" ? chosen : latest.bot,
    broadcasterRedemptions: role === "broadcasterRedemptions" ? chosen : latest.broadcasterRedemptions
  }));
  return chosen;
}

/**
 * Conditionally delete a stored OAuth token and record `status: "revoked"`.
 * When `options.expectedToken` is supplied, re-reads KV (and checks
 * `oauth_validation_status` for newer cross-PoP validations) first so stale
 * refresh or validation failures never delete or downgrade newer credentials.
 */
export async function revokeStoredOAuthTokenIfCurrent(
  env: Pick<TwitchEnvironment, "MICHANBOT_TOKENS">,
  role: OAuthTokenRole,
  reason: string,
  options: RevokeStoredOAuthTokenOptions = {}
): Promise<ConditionalRevokeResult> {
  const tokenKey = getOAuthTokenKey(role);
  const now = options.now ?? Date.now();
  const latestStatus = await loadOAuthValidationStatus(env);
  const latestRoleEntry = latestStatus[role];

  if (options.expectedToken) {
    let latestToken: OAuthTokenData | null = null;
    if (typeof env.MICHANBOT_TOKENS?.get === "function") {
      try {
        latestToken = await readStoredOAuthToken(env, tokenKey);
      } catch {
        oauthLog("oauth_token_revocation_skipped_kv_error", { role, tokenKey, reason });
        return {
          revoked: false,
          reason: "kv_read_error",
          currentToken: null,
          currentEntry: latestRoleEntry
        };
      }
      if (!latestToken || !normalizeOptionalString(latestToken.access_token)) {
        oauthLog("oauth_token_revocation_skipped_missing", { role, tokenKey, reason });
        return {
          revoked: false,
          reason: "missing_token",
          currentToken: null,
          currentEntry: latestRoleEntry
        };
      }
      if (!isSameOAuthTokenRecord(latestToken, options.expectedToken)) {
        oauthLog("oauth_token_revocation_skipped_stale", { role, tokenKey, reason });
        return {
          revoked: false,
          reason: "superseded_token",
          currentToken: latestToken,
          currentEntry: latestRoleEntry
        };
      }
    }

    if (hasNewerValidStatusForToken(latestRoleEntry, options.expectedToken, reason, options.observedAt)) {
      oauthLog("oauth_token_revocation_skipped_newer_status", { role, tokenKey, reason });
      return {
        revoked: false,
        reason: "newer_validation_status",
        currentToken: latestToken,
        currentEntry: latestRoleEntry
      };
    }
  }

  if (typeof env.MICHANBOT_TOKENS?.delete === "function") {
    try {
      await env.MICHANBOT_TOKENS.delete(tokenKey);
    } catch {
      // Best-effort cleanup.
    }
  }

  const entry: OAuthValidationEntry = Object.freeze({
    status: "revoked",
    reason,
    checkedAt: now,
    lastValidAt: options.previousEntry?.lastValidAt ?? latestRoleEntry.lastValidAt ?? null,
    userId: options.previousEntry?.userId ?? latestRoleEntry.userId ?? null
  });
  if (options.persistStatus !== false) {
    await writeOAuthValidationStatus(env, Object.freeze({
      bot: role === "bot" ? entry : latestStatus.bot,
      broadcasterRedemptions: role === "broadcasterRedemptions" ? entry : latestStatus.broadcasterRedemptions
    }));
  }
  oauthLog("oauth_token_revoked", { role, tokenKey, outcome: "revoked", reason }, true);
  return { revoked: true, entry };
}

export async function revokeStoredOAuthToken(
  env: Pick<TwitchEnvironment, "MICHANBOT_TOKENS">,
  role: OAuthTokenRole,
  reason: string,
  options: RevokeStoredOAuthTokenOptions = {}
): Promise<OAuthValidationEntry> {
  const result = await revokeStoredOAuthTokenIfCurrent(env, role, reason, options);
  return result.revoked ? result.entry : result.currentEntry;
}

/**
 * Remove obsolete broadcaster OAuth credentials and scope grant metadata
 * whenever the configured broadcaster account changes (or does not match the
 * stored credential's owner), so stale credentials can never be reused for
 * a different broadcaster.
 */
export async function clearObsoleteBroadcasterCredentials(
  env: Pick<TwitchEnvironment, "MICHANBOT_TOKENS" | "TWITCH_CONFIG">,
  options: {
    previousBroadcasterId?: string | null;
    nextBroadcasterId?: string | null;
    reason?: string;
    now?: number;
  } = {}
): Promise<boolean> {
  const prevId = options.previousBroadcasterId?.trim() || "";
  const nextId = options.nextBroadcasterId?.trim() || "";
  const now = options.now ?? Date.now();

  let storedToken: OAuthTokenData | null = null;
  if (typeof env.MICHANBOT_TOKENS?.get === "function") {
    try {
      storedToken = await env.MICHANBOT_TOKENS.get(BROADCASTER_REDEMPTIONS_TOKEN_KEY, "json");
    } catch {
      storedToken = null;
    }
  }

  const storedOwnerId = typeof storedToken?.user_id === "string" ? storedToken.user_id.trim() : "";
  const identityChanged = Boolean(prevId && nextId && prevId !== nextId);
  const tokenBelongsToOther = Boolean(
    storedToken &&
    nextId &&
    (!storedOwnerId || storedOwnerId !== nextId)
  );

  if (!identityChanged && !tokenBelongsToOther) {
    return false;
  }

  if (typeof env.MICHANBOT_TOKENS?.delete === "function") {
    try {
      await env.MICHANBOT_TOKENS.delete(BROADCASTER_REDEMPTIONS_TOKEN_KEY);
    } catch {
      // Best-effort cleanup.
    }
  }

  if (typeof env.TWITCH_CONFIG?.delete === "function") {
    try {
      await env.TWITCH_CONFIG.delete(TWITCH_BROADCASTER_GRANTS_KEY);
    } catch {
      // Best-effort cleanup.
    }
  } else if (typeof env.TWITCH_CONFIG?.put === "function") {
    try {
      await env.TWITCH_CONFIG.put(TWITCH_BROADCASTER_GRANTS_KEY, JSON.stringify({}));
    } catch {
      // Best-effort cleanup.
    }
  }

  await recordOAuthValidationEntry(
    env,
    "broadcasterRedemptions",
    Object.freeze({
      status: "missing",
      reason: options.reason || "broadcaster_identity_changed",
      checkedAt: now,
      lastValidAt: null,
      userId: nextId || null
    })
  );

  oauthLog("broadcaster_credentials_cleared", {
    role: "broadcasterRedemptions",
    tokenKey: BROADCASTER_REDEMPTIONS_TOKEN_KEY,
    outcome: "deleted",
    reason: options.reason || "broadcaster_identity_changed"
  });

  return true;
}

function checkValidatedMetadata(
  role: OAuthTokenRole,
  validated: Extract<TwitchTokenValidateOutcome, { kind: "valid" }>,
  expectedClientId: string,
  expectedUserId: string
): string | null {
  if (expectedClientId && validated.clientId && validated.clientId !== expectedClientId) {
    return "client_mismatch";
  }
  if (expectedUserId && validated.userId && validated.userId !== expectedUserId) {
    return "account_mismatch";
  }
  if (role === "broadcasterRedemptions") {
    if (validated.scopes.length > 0 && !validated.scopes.includes(BROADCASTER_REDEMPTIONS_SCOPE)) {
      return "missing_scope";
    }
  } else if (validated.scopes.length > 0) {
    const missingRequired = REQUIRED_BOT_VALIDATION_SCOPES.some(
      scope => !validated.scopes.includes(scope)
    );
    if (missingRequired) {
      return "missing_scope";
    }
  }
  return null;
}

function buildValidatedTokenRecord(
  stored: OAuthTokenData,
  validated: Extract<TwitchTokenValidateOutcome, { kind: "valid" }>,
  now: number
): { readonly updated: OAuthTokenData; readonly needsSync: boolean } {
  const nextExpiresAt = validated.expiresIn !== null
    ? now + validated.expiresIn * 1000
    : stored.expires_at;
  const nextScopes = validated.scopes.length > 0
    ? [...validated.scopes]
    : parseStoredScopes(stored.scope);
  const nextUserId = validated.userId || normalizeOptionalString(stored.user_id);

  const needsSync =
    (Boolean(nextUserId) && stored.user_id !== nextUserId) ||
    (nextExpiresAt !== undefined && stored.expires_at === undefined);

  const updated: OAuthTokenData = {
    access_token: stored.access_token,
    ...(typeof stored.refresh_token === "string" && stored.refresh_token.trim()
      ? { refresh_token: stored.refresh_token }
      : {}),
    ...(typeof nextExpiresAt === "number" && Number.isFinite(nextExpiresAt) && nextExpiresAt > 0
      ? { expires_at: nextExpiresAt }
      : {}),
    ...(nextScopes.length > 0 ? { scope: nextScopes } : {}),
    ...(nextUserId ? { user_id: nextUserId } : {}),
    validated_at: now
  };

  return { updated, needsSync };
}

async function persistValidatedTokenRecord(
  env: Pick<TwitchEnvironment, "MICHANBOT_TOKENS">,
  tokenKey: string,
  expectedToken: Pick<OAuthTokenData, "access_token" | "refresh_token">,
  record: OAuthTokenData,
  validated: Extract<TwitchTokenValidateOutcome, { kind: "valid" }>,
  now: number,
  forceWrite: boolean
): Promise<ConditionalWriteResult | null> {
  const { updated, needsSync } = buildValidatedTokenRecord(record, validated, now);
  if (!forceWrite && !needsSync) {
    return null;
  }
  return writeStoredOAuthTokenIfUnchanged(env, tokenKey, expectedToken, updated);
}

/**
 * Shared single-attempt Twitch refresh-token exchange used by both scheduled
 * validation and on-demand token helpers.
 */
export async function refreshOAuthTokenOnce(
  env: Pick<TwitchEnvironment, "TWITCH_CLIENT_ID" | "TWITCH_CLIENT_SECRET">,
  refreshToken: string,
  request: typeof fetch = fetch
): Promise<OAuthTokenRefreshOutcome> {
  const clientId = typeof env.TWITCH_CLIENT_ID === "string" ? env.TWITCH_CLIENT_ID.trim() : "";
  const clientSecret = typeof env.TWITCH_CLIENT_SECRET === "string" ? env.TWITCH_CLIENT_SECRET.trim() : "";
  if (!clientId || !clientSecret) {
    return { kind: "unverifiable", reason: "missing_client_credentials" };
  }

  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: clientId,
    client_secret: clientSecret
  });

  let response: Response;
  try {
    response = await request(TWITCH_TOKEN_URL, {
      method: "POST",
      body,
      signal: AbortSignal.timeout(TWITCH_OAUTH_TIMEOUT_MS)
    });
  } catch {
    return { kind: "unverifiable", reason: "network_error" };
  }

  if (!response.ok) {
    return classifyRefreshFailure(response);
  }

  try {
    const data = await response.json() as OAuthExchange;
    if (!data || typeof data.access_token !== "string" || !data.access_token.trim()) {
      return { kind: "unverifiable", reason: "invalid_response" };
    }
    return { kind: "ok", exchange: data };
  } catch {
    return { kind: "unverifiable", reason: "invalid_response" };
  }
}

async function reconcileSupersededToken(
  env: TwitchEnvironment,
  role: OAuthTokenRole,
  tokenKey: string,
  staleStored: OAuthTokenData,
  currentToken: OAuthTokenData | null,
  currentEntry: OAuthValidationEntry,
  options: {
    now: number;
    request: typeof fetch;
    expectedClientId: string;
    expectedUserId: string;
    persistStatus?: boolean;
    allowRevalidate: boolean;
  }
): Promise<TokenMaintenanceResult> {
  const { now, request, expectedClientId, expectedUserId, persistStatus, allowRevalidate } = options;

  if (!currentToken || !normalizeOptionalString(currentToken.access_token)) {
    return {
      role,
      tokenKey,
      outcome: "missing",
      reason: currentEntry.reason,
      entry: currentEntry,
      superseded: true
    };
  }

  // If another flow (such as /oauth/callback reauthorization or another
  // scheduled validation) already validated this replacement token, preserve
  // its credentials and status without redundant network calls or KV writes.
  const validatedByNewerFlow =
    typeof currentToken.validated_at === "number" &&
    Number.isFinite(currentToken.validated_at) &&
    currentToken.validated_at !== staleStored.validated_at;

  if (validatedByNewerFlow) {
    const validatedAt = currentToken.validated_at as number;
    const preservedEntry: OAuthValidationEntry = currentEntry.status === "valid"
      ? currentEntry
      : Object.freeze({
          status: "valid",
          reason: null,
          checkedAt: validatedAt,
          lastValidAt: validatedAt,
          userId: normalizeOptionalString(currentToken.user_id) || currentEntry.userId || null
        });
    oauthLog("oauth_token_validation_superseded", {
      role,
      tokenKey,
      outcome: "valid",
      revalidated: false
    });
    return {
      role,
      tokenKey,
      outcome: "valid",
      reason: null,
      entry: preservedEntry,
      superseded: true
    };
  }

  if (!allowRevalidate) {
    oauthLog("oauth_token_validation_superseded", {
      role,
      tokenKey,
      outcome: currentEntry.status === "valid" ? "valid" : "unverifiable",
      revalidated: false
    });
    return {
      role,
      tokenKey,
      outcome: currentEntry.status === "valid" ? "valid" : "unverifiable",
      reason: currentEntry.status === "valid" ? null : "concurrent_token_rotation",
      entry: currentEntry,
      superseded: true
    };
  }

  // Replacement came from an on-demand refresh (which does not call /validate):
  // run a single validation pass against the replacement token to satisfy
  // Twitch's hourly validation requirement without triggering another refresh.
  if (role === "broadcasterRedemptions" && expectedUserId) {
    const ownerId = normalizeOptionalString(currentToken.user_id);
    if (!ownerId || ownerId !== expectedUserId) {
      const revokeRes = await revokeStoredOAuthTokenIfCurrent(env, role, "account_mismatch", {
        now,
        previousEntry: currentEntry,
        persistStatus,
        expectedToken: currentToken,
        observedAt: now
      });
      if (revokeRes.revoked) {
        return { role, tokenKey, outcome: "revoked", reason: "account_mismatch", entry: revokeRes.entry };
      }
      return {
        role,
        tokenKey,
        outcome: revokeRes.currentEntry.status === "valid" ? "valid" : "unverifiable",
        reason: revokeRes.currentEntry.reason,
        entry: revokeRes.currentEntry,
        superseded: true
      };
    }
  }

  const validated = await validateTwitchAccessToken(currentToken.access_token as string, request);
  if (validated.kind === "valid") {
    const mismatchReason = checkValidatedMetadata(role, validated, expectedClientId, expectedUserId);
    if (mismatchReason) {
      const revokeRes = await revokeStoredOAuthTokenIfCurrent(env, role, mismatchReason, {
        now,
        previousEntry: currentEntry,
        persistStatus,
        expectedToken: currentToken,
        observedAt: now
      });
      if (revokeRes.revoked) {
        return { role, tokenKey, outcome: "revoked", reason: mismatchReason, entry: revokeRes.entry };
      }
      return {
        role,
        tokenKey,
        outcome: revokeRes.currentEntry.status === "valid" ? "valid" : "unverifiable",
        reason: revokeRes.currentEntry.reason,
        entry: revokeRes.currentEntry,
        superseded: true
      };
    }

    const writeRes = await persistValidatedTokenRecord(env, tokenKey, currentToken, currentToken, validated, now, false);
    if (writeRes && !writeRes.written && writeRes.reason === "superseded_token") {
      const refreshedStatus = await loadOAuthValidationStatus(env);
      return {
        role,
        tokenKey,
        outcome: "valid",
        reason: null,
        entry: refreshedStatus[role].status === "valid" ? refreshedStatus[role] : currentEntry,
        superseded: true
      };
    }

    const entry: OAuthValidationEntry = Object.freeze({
      status: "valid",
      reason: null,
      checkedAt: now,
      lastValidAt: now,
      userId: validated.userId || normalizeOptionalString(currentToken.user_id) || null
    });
    const recorded = persistStatus
      ? await recordValidationEntryIfFresher(env, role, entry)
      : entry;
    oauthLog("oauth_token_validated", {
      role,
      tokenKey,
      outcome: "valid",
      recoveredFromConcurrentRefresh: true,
      expiresIn: validated.expiresIn ?? undefined
    });
    return { role, tokenKey, outcome: "valid", reason: null, entry: recorded };
  }

  const unverifiableReason = validated.kind === "invalid_token"
    ? "concurrent_token_rotation"
    : validated.reason;
  const entry: OAuthValidationEntry = Object.freeze({
    status: "unverifiable",
    reason: unverifiableReason,
    checkedAt: now,
    lastValidAt: currentEntry.lastValidAt ?? currentToken.validated_at ?? null,
    userId: normalizeOptionalString(currentToken.user_id) || currentEntry.userId || null
  });
  const recorded = persistStatus
    ? await recordValidationEntryIfFresher(env, role, entry)
    : entry;
  oauthLog("oauth_token_validation_unverifiable", {
    role,
    tokenKey,
    outcome: "unverifiable",
    reason: unverifiableReason,
    httpStatus: validated.status
  });
  return { role, tokenKey, outcome: "unverifiable", reason: unverifiableReason, entry: recorded };
}

/**
 * Validate a single stored OAuth token against Twitch's /oauth2/validate endpoint,
 * refreshing once if expired, revoking & removing it if Twitch confirms revocation
 * or account/client/scope mismatch (only if the stored KV record is unchanged),
 * and preserving it untouched on temporary errors or concurrent token rotation.
 */
export async function validateStoredOAuthToken(
  env: TwitchEnvironment,
  role: OAuthTokenRole,
  options: {
    now?: number;
    request?: typeof fetch;
    previousEntry?: OAuthValidationEntry;
    expectedUserId?: string;
    persistStatus?: boolean;
  } = {}
): Promise<TokenMaintenanceResult> {
  const tokenKey = getOAuthTokenKey(role);
  const now = options.now ?? Date.now();
  const observedAt = now;
  const request = options.request ?? fetch;
  const previousEntry = options.previousEntry ?? EMPTY_ENTRY;

  if (typeof env.MICHANBOT_TOKENS?.get !== "function") {
    return { role, tokenKey, outcome: "missing", reason: null, entry: previousEntry };
  }

  let stored: OAuthTokenData | null = null;
  try {
    stored = await readStoredOAuthToken(env, tokenKey);
  } catch {
    const entry: OAuthValidationEntry = Object.freeze({
      status: "unverifiable",
      reason: "kv_read_error",
      checkedAt: now,
      lastValidAt: previousEntry.lastValidAt,
      userId: previousEntry.userId
    });
    return { role, tokenKey, outcome: "unverifiable", reason: "kv_read_error", entry };
  }

  if (!stored || !normalizeOptionalString(stored.access_token)) {
    // Preserve prior revoked status so /admin keeps showing the reauthorization prompt.
    const entry: OAuthValidationEntry = previousEntry.status === "revoked"
      ? Object.freeze({
          status: "revoked",
          reason: previousEntry.reason,
          checkedAt: now,
          lastValidAt: previousEntry.lastValidAt,
          userId: previousEntry.userId
        })
      : Object.freeze({
          status: "missing",
          reason: previousEntry.reason === "broadcaster_identity_changed" ? previousEntry.reason : null,
          checkedAt: now,
          lastValidAt: null,
          userId: null
        });
    const recorded = options.persistStatus
      ? await recordValidationEntryIfFresher(env, role, entry)
      : entry;
    return { role, tokenKey, outcome: "missing", reason: recorded.reason, entry: recorded };
  }

  let expectedUserId = options.expectedUserId?.trim() || "";
  if (!expectedUserId) {
    try {
      const identity = getTwitchIdentity(env);
      expectedUserId = role === "bot" ? identity.botId : identity.broadcasterId;
    } catch {
      expectedUserId = "";
    }
  }
  const expectedClientId = typeof env.TWITCH_CLIENT_ID === "string" ? env.TWITCH_CLIENT_ID.trim() : "";

  const handleRevocation = async (
    reason: string,
    allowRevalidate: boolean
  ): Promise<TokenMaintenanceResult> => {
    const revokeRes = await revokeStoredOAuthTokenIfCurrent(env, role, reason, {
      now,
      previousEntry,
      persistStatus: options.persistStatus,
      expectedToken: stored,
      observedAt
    });
    if (revokeRes.revoked) {
      return { role, tokenKey, outcome: "revoked", reason, entry: revokeRes.entry };
    }
    if (revokeRes.reason === "newer_validation_status") {
      return {
        role,
        tokenKey,
        outcome: "valid",
        reason: null,
        entry: revokeRes.currentEntry,
        superseded: true
      };
    }
    if (revokeRes.reason === "kv_read_error") {
      const entry: OAuthValidationEntry = Object.freeze({
        status: "unverifiable",
        reason: "kv_read_error",
        checkedAt: now,
        lastValidAt: previousEntry.lastValidAt ?? stored.validated_at ?? null,
        userId: normalizeOptionalString(stored.user_id) || previousEntry.userId
      });
      return { role, tokenKey, outcome: "unverifiable", reason: "kv_read_error", entry };
    }
    return reconcileSupersededToken(env, role, tokenKey, stored, revokeRes.currentToken, revokeRes.currentEntry, {
      now,
      request,
      expectedClientId,
      expectedUserId,
      persistStatus: options.persistStatus,
      allowRevalidate
    });
  };

  const checkSupersededBeforeUnverifiable = async (): Promise<TokenMaintenanceResult | null> => {
    try {
      const latestToken = await readStoredOAuthToken(env, tokenKey);
      if (!isSameOAuthTokenRecord(latestToken, stored)) {
        const latestStatus = await loadOAuthValidationStatus(env);
        return reconcileSupersededToken(env, role, tokenKey, stored, latestToken, latestStatus[role], {
          now,
          request,
          expectedClientId,
          expectedUserId,
          persistStatus: options.persistStatus,
          allowRevalidate: false
        });
      }
    } catch {
      // Fall through to unverifiable result while preserving KV.
    }
    return null;
  };

  // Reject stale broadcaster credentials immediately when stored owner mismatches configured broadcaster.
  if (role === "broadcasterRedemptions" && expectedUserId) {
    const storedOwnerId = normalizeOptionalString(stored.user_id);
    if (!storedOwnerId || storedOwnerId !== expectedUserId) {
      return handleRevocation("account_mismatch", true);
    }
  }

  const needsProactiveRefresh =
    hasValidTokenExpiry(stored) && now >= stored.expires_at - OAUTH_SCHEDULED_REFRESH_BUFFER_MS;

  if (!needsProactiveRefresh) {
    const validated = await validateTwitchAccessToken(stored.access_token as string, request);
    if (validated.kind === "valid") {
      const mismatchReason = checkValidatedMetadata(role, validated, expectedClientId, expectedUserId);
      if (mismatchReason) {
        return handleRevocation(mismatchReason, true);
      }

      const writeRes = await persistValidatedTokenRecord(env, tokenKey, stored, stored, validated, now, false);
      if (writeRes && !writeRes.written && writeRes.reason === "superseded_token") {
        const latestStatus = await loadOAuthValidationStatus(env);
        return reconcileSupersededToken(env, role, tokenKey, stored, writeRes.currentToken, latestStatus[role], {
          now,
          request,
          expectedClientId,
          expectedUserId,
          persistStatus: options.persistStatus,
          allowRevalidate: false
        });
      }

      const entry: OAuthValidationEntry = Object.freeze({
        status: "valid",
        reason: null,
        checkedAt: now,
        lastValidAt: now,
        userId: validated.userId || normalizeOptionalString(stored.user_id) || null
      });
      const recorded = options.persistStatus
        ? await recordValidationEntryIfFresher(env, role, entry)
        : entry;
      oauthLog("oauth_token_validated", {
        role,
        tokenKey,
        outcome: "valid",
        expiresIn: validated.expiresIn ?? undefined
      });
      return { role, tokenKey, outcome: "valid", reason: null, entry: recorded };
    }

    if (validated.kind === "unverifiable") {
      const supersededResult = await checkSupersededBeforeUnverifiable();
      if (supersededResult) {
        return supersededResult;
      }
      const entry: OAuthValidationEntry = Object.freeze({
        status: "unverifiable",
        reason: validated.reason,
        checkedAt: now,
        lastValidAt: previousEntry.lastValidAt ?? stored.validated_at ?? null,
        userId: normalizeOptionalString(stored.user_id) || previousEntry.userId
      });
      const recorded = options.persistStatus
        ? await recordValidationEntryIfFresher(env, role, entry)
        : entry;
      oauthLog("oauth_token_validation_unverifiable", {
        role,
        tokenKey,
        outcome: "unverifiable",
        reason: validated.reason,
        httpStatus: validated.status
      });
      return { role, tokenKey, outcome: "unverifiable", reason: validated.reason, entry: recorded };
    }
    // HTTP 401 -> expired or revoked: attempt a single refresh to distinguish them.
  }

  // Expired or HTTP 401: try refreshing once with the stored refresh_token.
  const refreshToken = normalizeOptionalString(stored.refresh_token);
  if (!refreshToken) {
    return handleRevocation("missing_refresh_token", true);
  }

  const refreshOutcome = await refreshOAuthTokenOnce(env, refreshToken, request);
  if (refreshOutcome.kind === "revoked") {
    return handleRevocation(refreshOutcome.reason, true);
  }

  if (refreshOutcome.kind === "unverifiable") {
    const supersededResult = await checkSupersededBeforeUnverifiable();
    if (supersededResult) {
      return supersededResult;
    }
    const entry: OAuthValidationEntry = Object.freeze({
      status: "unverifiable",
      reason: refreshOutcome.reason,
      checkedAt: now,
      lastValidAt: previousEntry.lastValidAt ?? stored.validated_at ?? null,
      userId: normalizeOptionalString(stored.user_id) || previousEntry.userId
    });
    const recorded = options.persistStatus
      ? await recordValidationEntryIfFresher(env, role, entry)
      : entry;
    oauthLog("oauth_token_validation_unverifiable", {
      role,
      tokenKey,
      outcome: "unverifiable",
      reason: refreshOutcome.reason,
      httpStatus: "status" in refreshOutcome ? refreshOutcome.status : undefined
    });
    return { role, tokenKey, outcome: "unverifiable", reason: refreshOutcome.reason, entry: recorded };
  }

  const exchange = refreshOutcome.exchange;
  const refreshedScopes = parseStoredScopes(exchange.scope);
  const storedScopes = parseStoredScopes(stored.scope);
  const refreshedRecord: OAuthTokenData = {
    access_token: exchange.access_token,
    refresh_token: exchange.refresh_token || stored.refresh_token,
    ...(typeof exchange.expires_in === "number" && Number.isFinite(exchange.expires_in) && exchange.expires_in > 0
      ? { expires_at: now + exchange.expires_in * 1000 }
      : {}),
    scope: refreshedScopes.length > 0 ? refreshedScopes : storedScopes,
    ...(normalizeOptionalString(stored.user_id)
      ? { user_id: normalizeOptionalString(stored.user_id) }
      : expectedUserId
        ? { user_id: expectedUserId }
        : {})
  };

  // Validate before persisting so each refresh performs at most one KV write
  // to `tokenKey` (respecting Cloudflare KV's 1 write/second per-key limit).
  const postRefreshValidation = await validateTwitchAccessToken(exchange.access_token, request);
  if (postRefreshValidation.kind === "valid") {
    const mismatchReason = checkValidatedMetadata(role, postRefreshValidation, expectedClientId, expectedUserId);
    if (mismatchReason) {
      return handleRevocation(mismatchReason, true);
    }

    const writeRes = await persistValidatedTokenRecord(
      env,
      tokenKey,
      stored,
      refreshedRecord,
      postRefreshValidation,
      now,
      true
    );
    if (writeRes && !writeRes.written && writeRes.reason === "superseded_token") {
      const latestStatus = await loadOAuthValidationStatus(env);
      return reconcileSupersededToken(env, role, tokenKey, stored, writeRes.currentToken, latestStatus[role], {
        now,
        request,
        expectedClientId,
        expectedUserId,
        persistStatus: options.persistStatus,
        allowRevalidate: false
      });
    }

    const entry: OAuthValidationEntry = Object.freeze({
      status: "valid",
      reason: null,
      checkedAt: now,
      lastValidAt: now,
      userId: postRefreshValidation.userId || refreshedRecord.user_id || null
    });
    const recorded = options.persistStatus
      ? await recordValidationEntryIfFresher(env, role, entry)
      : entry;
    oauthLog("oauth_token_refreshed_and_validated", {
      role,
      tokenKey,
      outcome: "refreshed",
      expiresIn: postRefreshValidation.expiresIn ?? undefined
    });
    return { role, tokenKey, outcome: "refreshed", reason: null, entry: recorded };
  }

  if (postRefreshValidation.kind === "invalid_token") {
    return handleRevocation("authorization_revoked", true);
  }

  // Persist the rotated refresh token once so transient /validate errors never lose it,
  // unless a concurrent refresh or reauthorization already replaced `stored`.
  const writeRes = await writeStoredOAuthTokenIfUnchanged(env, tokenKey, stored, refreshedRecord);
  if (!writeRes.written && writeRes.reason === "superseded_token") {
    const latestStatus = await loadOAuthValidationStatus(env);
    return reconcileSupersededToken(env, role, tokenKey, stored, writeRes.currentToken, latestStatus[role], {
      now,
      request,
      expectedClientId,
      expectedUserId,
      persistStatus: options.persistStatus,
      allowRevalidate: false
    });
  }

  const entry: OAuthValidationEntry = Object.freeze({
    status: "unverifiable",
    reason: postRefreshValidation.reason,
    checkedAt: now,
    lastValidAt: previousEntry.lastValidAt ?? stored.validated_at ?? null,
    userId: refreshedRecord.user_id || previousEntry.userId
  });
  const recorded = options.persistStatus
    ? await recordValidationEntryIfFresher(env, role, entry)
    : entry;
  oauthLog("oauth_token_validation_unverifiable", {
    role,
    tokenKey,
    outcome: "unverifiable",
    reason: postRefreshValidation.reason,
    httpStatus: postRefreshValidation.status
  });
  return { role, tokenKey, outcome: "unverifiable", reason: postRefreshValidation.reason, entry: recorded };
}

function isValidationDue(entry: OAuthValidationEntry, now: number): boolean {
  if (entry.checkedAt === null) {
    return true;
  }
  const elapsed = now - entry.checkedAt;
  if (elapsed < 0) {
    return true;
  }
  if (entry.status === "unverifiable") {
    return elapsed >= OAUTH_VALIDATION_RETRY_MS;
  }
  return elapsed >= OAUTH_VALIDATION_INTERVAL_MS;
}

/**
 * Periodic OAuth validation entrypoint invoked from the existing minute Cron Trigger.
 * Runs independently of Core and feature switches (including MODULE_REMINDERS and
 * Point Redemption) because Twitch requires hourly /oauth2/validate calls for any
 * stored OAuth session even when features are idle or paused.
 * Never throws so scheduled reminders and maintenance remain unaffected.
 */
export async function runScheduledOAuthValidation(
  env: TwitchEnvironment,
  options: {
    now?: number;
    request?: typeof fetch;
    force?: boolean;
  } = {}
): Promise<ScheduledOAuthValidationResult> {
  const now = options.now ?? Date.now();
  const request = options.request ?? fetch;

  if (typeof env.MICHANBOT_TOKENS?.get !== "function") {
    return { checked: false, skipped: true, reason: "tokens_kv_unavailable" };
  }

  if (!options.force) {
    const utcMinute = new Date(now).getUTCMinutes();
    if (utcMinute % OAUTH_VALIDATION_CRON_STEP_MINUTES !== 0) {
      return { checked: false, skipped: true, reason: "outside_interval_tick" };
    }
  }

  try {
    const currentStatus = await loadOAuthValidationStatus(env);
    const botDue = Boolean(options.force) || isValidationDue(currentStatus.bot, now);
    const broadcasterDue = Boolean(options.force) || isValidationDue(currentStatus.broadcasterRedemptions, now);

    if (!botDue && !broadcasterDue) {
      return { checked: false, skipped: true, reason: "not_due" };
    }

    const results: TokenMaintenanceResult[] = [];
    let botResult: TokenMaintenanceResult | null = null;
    let broadcasterResult: TokenMaintenanceResult | null = null;

    if (botDue) {
      botResult = await validateStoredOAuthToken(env, "bot", {
        now,
        request,
        previousEntry: currentStatus.bot,
        persistStatus: false
      });
      results.push(botResult);
    }

    if (broadcasterDue) {
      broadcasterResult = await validateStoredOAuthToken(env, "broadcasterRedemptions", {
        now,
        request,
        previousEntry: currentStatus.broadcasterRedemptions,
        persistStatus: false
      });
      results.push(broadcasterResult);
    }

    // Re-read status before persisting so concurrent reauthorization or
    // independent updates to the other role are never overwritten with stale data.
    const latestStatus = await loadOAuthValidationStatus(env);
    const mergedBot = selectFresherStatusEntry(
      latestStatus.bot,
      botResult ? botResult.entry : null,
      Boolean(botResult?.superseded)
    );
    const mergedBroadcaster = selectFresherStatusEntry(
      latestStatus.broadcasterRedemptions,
      broadcasterResult ? broadcasterResult.entry : null,
      Boolean(broadcasterResult?.superseded)
    );

    if (
      !validationEntriesEqual(mergedBot, latestStatus.bot) ||
      !validationEntriesEqual(mergedBroadcaster, latestStatus.broadcasterRedemptions)
    ) {
      await writeOAuthValidationStatus(env, Object.freeze({
        bot: mergedBot,
        broadcasterRedemptions: mergedBroadcaster
      }));
    }

    return {
      checked: true,
      skipped: false,
      results
    };
  } catch (error) {
    oauthLog("oauth_validation_cycle_failed", {
      outcome: "unverifiable",
      reason: error instanceof Error ? error.name : "unknown_error"
    }, true);
    return { checked: false, skipped: false, reason: "unexpected_error" };
  }
}
