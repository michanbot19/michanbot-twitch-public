import type { OAuthTokenData, TwitchEnvironment } from "../types.ts";
import { CONFIG } from "../config.ts";
import { getTokensKv, getTokensKvBindingName } from "../config/bindings.ts";
import { getTwitchIdentity } from "../config/identity.ts";
import { requireBindingMethod, requireConfiguredString } from "../config/validation.ts";
import {
  BOT_OAUTH_TOKEN_KEY,
  BROADCASTER_REDEMPTIONS_SCOPE,
  BROADCASTER_REDEMPTIONS_TOKEN_KEY,
  hasValidTokenExpiry,
  parseStoredScopes,
  readStoredOAuthToken,
  refreshOAuthTokenOnce,
  revokeStoredOAuthTokenIfCurrent,
  writeStoredOAuthTokenIfUnchanged
} from "./validation.ts";

export { BROADCASTER_REDEMPTIONS_SCOPE, BROADCASTER_REDEMPTIONS_TOKEN_KEY };

export type BroadcasterRedemptionsTokenErrorReason =
  | "missing_token"
  | "missing_scope"
  | "account_mismatch"
  | "refresh_failed"
  | "temporary_error";

export class BroadcasterRedemptionsTokenError extends Error {
  readonly reason: BroadcasterRedemptionsTokenErrorReason;

  constructor(reason: BroadcasterRedemptionsTokenErrorReason, message: string) {
    super(message);
    this.name = "BroadcasterRedemptionsTokenError";
    this.reason = reason;
  }
}

function isUsableReplacementAccessToken(
  candidate: OAuthTokenData | null | undefined,
  now: number
): candidate is OAuthTokenData & { access_token: string } {
  if (!candidate || typeof candidate.access_token !== "string" || !candidate.access_token.trim()) {
    return false;
  }
  return !hasValidTokenExpiry(candidate) || now < candidate.expires_at - CONFIG.tokenRefreshBufferMs;
}

function validateBroadcasterReplacement(
  candidate: OAuthTokenData | null | undefined,
  expectedBroadcasterId: string,
  now: number
): { readonly kind: "usable"; readonly accessToken: string } | { readonly kind: "account_mismatch" | "missing_scope" | "unusable" } {
  if (!candidate || typeof candidate.access_token !== "string" || !candidate.access_token.trim()) {
    return { kind: "unusable" };
  }
  const ownerId = typeof candidate.user_id === "string" ? candidate.user_id.trim() : "";
  if (expectedBroadcasterId && (!ownerId || ownerId !== expectedBroadcasterId)) {
    return { kind: "account_mismatch" };
  }
  const scopes = parseStoredScopes(candidate.scope);
  if (scopes.length > 0 && !scopes.includes(BROADCASTER_REDEMPTIONS_SCOPE)) {
    return { kind: "missing_scope" };
  }
  if (!isUsableReplacementAccessToken(candidate, now)) {
    return { kind: "unusable" };
  }
  return { kind: "usable", accessToken: candidate.access_token };
}

// Token KV schema, expiration buffer and refresh HTTP semantics are preserved.
export async function getBotAccessToken(
  env: TwitchEnvironment,
  request: typeof fetch = fetch
): Promise<string> {
  const tokensKv = getTokensKv(env);
  const tokensKvName = getTokensKvBindingName(env);
  requireBindingMethod(tokensKv, tokensKvName, "get", "kv_namespaces");
  const observedAt = Date.now();
  const stored = await readStoredOAuthToken(env, BOT_OAUTH_TOKEN_KEY);

  if (!stored?.access_token) {
    throw new Error(
      "Bot OAuth token missing. Reauthorize the bot account."
    );
  }

  if (
    hasValidTokenExpiry(stored) &&
    Date.now() <
      stored.expires_at - CONFIG.tokenRefreshBufferMs
  ) {
    return stored.access_token;
  }

  if (!stored.refresh_token) {
    throw new Error(
      "Bot OAuth refresh token missing."
    );
  }

  requireConfiguredString(env.TWITCH_CLIENT_ID, "TWITCH_CLIENT_ID");
  requireConfiguredString(env.TWITCH_CLIENT_SECRET, "TWITCH_CLIENT_SECRET");
  requireBindingMethod(tokensKv, tokensKvName, "put", "kv_namespaces");

  const refreshOutcome = await refreshOAuthTokenOnce(env, stored.refresh_token, request);

  if (refreshOutcome.kind === "revoked") {
    const revokeResult = await revokeStoredOAuthTokenIfCurrent(
      env,
      "bot",
      refreshOutcome.reason,
      {
        expectedToken: stored,
        observedAt
      }
    );
    if (
      !revokeResult.revoked &&
      revokeResult.reason === "superseded_token" &&
      isUsableReplacementAccessToken(revokeResult.currentToken, Date.now())
    ) {
      return revokeResult.currentToken.access_token;
    }
    throw new Error(
      `Twitch token refresh failed: ${refreshOutcome.status}`
    );
  }

  if (refreshOutcome.kind === "unverifiable") {
    const detail = "status" in refreshOutcome ? String(refreshOutcome.status) : refreshOutcome.reason;
    throw new Error(
      `Twitch token refresh failed: ${detail}`
    );
  }

  const data = refreshOutcome.exchange;

  const updated: OAuthTokenData = {
    access_token: data.access_token,
    refresh_token:
      data.refresh_token || stored.refresh_token,
    expires_at:
      Date.now() + data.expires_in * 1000,
    scope: data.scope || stored.scope,
    ...(typeof stored.user_id === "string" && stored.user_id.trim()
      ? { user_id: stored.user_id.trim() }
      : {}),
    ...(typeof stored.validated_at === "number" && Number.isFinite(stored.validated_at)
      ? { validated_at: stored.validated_at }
      : {})
  };

  const writeResult = await writeStoredOAuthTokenIfUnchanged(
    env,
    BOT_OAUTH_TOKEN_KEY,
    stored,
    updated
  );
  if (
    !writeResult.written &&
    writeResult.reason === "superseded_token" &&
    isUsableReplacementAccessToken(writeResult.currentToken, Date.now())
  ) {
    return writeResult.currentToken.access_token;
  }

  return updated.access_token as string;
}

/**
 * Retrieve and auto-refresh the broadcaster's read-only `channel:read:redemptions`
 * User Access Token stored under `TWITCH_TOKENS["broadcaster_redemptions_oauth"]`
 * (or legacy `MICHANBOT_TOKENS`).
 * Used by `/admin` to read the channel's custom Channel Points rewards via Helix.
 */
export async function getBroadcasterRedemptionsAccessToken(
  env: TwitchEnvironment,
  options: {
    request?: typeof fetch;
    forceRefresh?: boolean;
    expectedBroadcasterId?: string;
    /** Optional access token that just received 401; if KV already holds a newer token, reuse it instead of forcing another refresh. */
    failedAccessToken?: string;
  } = {}
): Promise<string> {
  const request = options.request ?? fetch;
  const tokensKv = getTokensKv(env);
  const tokensKvName = getTokensKvBindingName(env);
  requireBindingMethod(tokensKv, tokensKvName, "get", "kv_namespaces");
  const observedAt = Date.now();
  const stored = await readStoredOAuthToken(env, BROADCASTER_REDEMPTIONS_TOKEN_KEY);

  if (!stored || typeof stored.access_token !== "string" || !stored.access_token.trim()) {
    throw new BroadcasterRedemptionsTokenError(
      "missing_token",
      "Broadcaster Channel Points OAuth token is not stored yet. Authorize the Streamer account in Point Redemption."
    );
  }

  let expectedBroadcasterId = options.expectedBroadcasterId?.trim() || "";
  if (!expectedBroadcasterId) {
    try {
      expectedBroadcasterId = getTwitchIdentity(env).broadcasterId;
    } catch {
      expectedBroadcasterId = "";
    }
  }

  const storedOwnerId = typeof stored.user_id === "string" ? stored.user_id.trim() : "";
  if (expectedBroadcasterId && (!storedOwnerId || storedOwnerId !== expectedBroadcasterId)) {
    const revokeResult = await revokeStoredOAuthTokenIfCurrent(
      env,
      "broadcasterRedemptions",
      "account_mismatch",
      {
        expectedToken: stored,
        observedAt
      }
    );
    if (!revokeResult.revoked && revokeResult.reason === "superseded_token") {
      const replacement = validateBroadcasterReplacement(
        revokeResult.currentToken,
        expectedBroadcasterId,
        Date.now()
      );
      if (replacement.kind === "usable") {
        return replacement.accessToken;
      }
    }
    throw new BroadcasterRedemptionsTokenError(
      "account_mismatch",
      "Stored broadcaster Channel Points token belongs to a different Twitch account and was removed. Re-authorize the current Streamer account."
    );
  }

  const storedScopes = parseStoredScopes(stored.scope);
  if (storedScopes.length > 0 && !storedScopes.includes(BROADCASTER_REDEMPTIONS_SCOPE)) {
    throw new BroadcasterRedemptionsTokenError(
      "missing_scope",
      `Stored broadcaster OAuth token is missing the "${BROADCASTER_REDEMPTIONS_SCOPE}" scope.`
    );
  }

  const hasValidExpiry = hasValidTokenExpiry(stored);
  const notNearExpiry = !hasValidExpiry || Date.now() < stored.expires_at - CONFIG.tokenRefreshBufferMs;

  if (
    notNearExpiry &&
    (
      !options.forceRefresh ||
      (
        typeof options.failedAccessToken === "string" &&
        options.failedAccessToken.trim().length > 0 &&
        stored.access_token !== options.failedAccessToken
      )
    )
  ) {
    return stored.access_token;
  }

  if (typeof stored.refresh_token !== "string" || !stored.refresh_token.trim()) {
    throw new BroadcasterRedemptionsTokenError(
      "refresh_failed",
      "Broadcaster Channel Points refresh token is missing. Re-authorize the Streamer account."
    );
  }

  requireConfiguredString(env.TWITCH_CLIENT_ID, "TWITCH_CLIENT_ID");
  requireConfiguredString(env.TWITCH_CLIENT_SECRET, "TWITCH_CLIENT_SECRET");
  requireBindingMethod(tokensKv, tokensKvName, "put", "kv_namespaces");

  const refreshOutcome = await refreshOAuthTokenOnce(env, stored.refresh_token, request);

  if (refreshOutcome.kind === "revoked") {
    const revokeResult = await revokeStoredOAuthTokenIfCurrent(
      env,
      "broadcasterRedemptions",
      refreshOutcome.reason,
      {
        expectedToken: stored,
        observedAt
      }
    );
    if (!revokeResult.revoked) {
      if (revokeResult.reason === "superseded_token") {
        const replacement = validateBroadcasterReplacement(
          revokeResult.currentToken,
          expectedBroadcasterId,
          Date.now()
        );
        if (replacement.kind === "usable") {
          return replacement.accessToken;
        }
        if (replacement.kind === "account_mismatch") {
          throw new BroadcasterRedemptionsTokenError(
            "account_mismatch",
            "Stored broadcaster Channel Points token belongs to a different Twitch account. Re-authorize the current Streamer account."
          );
        }
        if (replacement.kind === "missing_scope") {
          throw new BroadcasterRedemptionsTokenError(
            "missing_scope",
            `Stored broadcaster OAuth token is missing the "${BROADCASTER_REDEMPTIONS_SCOPE}" scope.`
          );
        }
        throw new BroadcasterRedemptionsTokenError(
          "temporary_error",
          "Broadcaster OAuth token was updated concurrently; please retry."
        );
      }
      if (revokeResult.reason === "missing_token") {
        throw new BroadcasterRedemptionsTokenError(
          "missing_token",
          "Broadcaster Channel Points OAuth token is not stored yet. Authorize the Streamer account in Point Redemption."
        );
      }
      throw new BroadcasterRedemptionsTokenError(
        "temporary_error",
        "Broadcaster OAuth token was recently validated; please retry once KV updates propagate."
      );
    }
    throw new BroadcasterRedemptionsTokenError(
      "refresh_failed",
      `Twitch broadcaster token refresh failed (HTTP ${refreshOutcome.status}). Re-authorize the Streamer account.`
    );
  }

  if (refreshOutcome.kind === "unverifiable") {
    const detail = "status" in refreshOutcome
      ? `Twitch broadcaster token refresh temporarily failed (HTTP ${refreshOutcome.status}).`
      : refreshOutcome.reason === "network_error"
        ? "Couldn't reach Twitch to refresh the broadcaster token right now."
        : "Twitch broadcaster token refresh returned an invalid response.";
    throw new BroadcasterRedemptionsTokenError("temporary_error", detail);
  }

  const data = refreshOutcome.exchange;

  const nextScopes = parseStoredScopes(data.scope);
  if (nextScopes.length > 0 && !nextScopes.includes(BROADCASTER_REDEMPTIONS_SCOPE)) {
    throw new BroadcasterRedemptionsTokenError(
      "missing_scope",
      `Refreshed broadcaster OAuth token is missing the "${BROADCASTER_REDEMPTIONS_SCOPE}" scope.`
    );
  }

  const updated: OAuthTokenData = {
    access_token: data.access_token,
    refresh_token: data.refresh_token || stored.refresh_token,
    ...(typeof data.expires_in === "number" && Number.isFinite(data.expires_in) && data.expires_in > 0
      ? { expires_at: Date.now() + data.expires_in * 1000 }
      : {}),
    scope: nextScopes.length > 0 ? nextScopes : storedScopes,
    ...(storedOwnerId
      ? { user_id: storedOwnerId }
      : expectedBroadcasterId
        ? { user_id: expectedBroadcasterId }
        : {}),
    ...(typeof stored.validated_at === "number" && Number.isFinite(stored.validated_at)
      ? { validated_at: stored.validated_at }
      : {})
  };

  const writeResult = await writeStoredOAuthTokenIfUnchanged(
    env,
    BROADCASTER_REDEMPTIONS_TOKEN_KEY,
    stored,
    updated
  );
  if (!writeResult.written && writeResult.reason === "superseded_token") {
    const replacement = validateBroadcasterReplacement(
      writeResult.currentToken,
      expectedBroadcasterId,
      Date.now()
    );
    if (replacement.kind === "usable") {
      return replacement.accessToken;
    }
  }

  return updated.access_token as string;
}
