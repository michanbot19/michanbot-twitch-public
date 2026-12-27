import type { TwitchEnvironment } from "../types.ts";
import type { OAuthExchange, ValidatedIdentity } from "./types.ts";
import { getTokensKv, getTokensKvBindingName } from "../config/bindings.ts";
import { getTwitchIdentity } from "../config/identity.ts";
import { textResponse } from "../utils.ts";
import { requireBindingMethod, requireConfiguredString } from "../config/validation.ts";
import {
  BOT_OAUTH_TOKEN_KEY,
  BROADCASTER_REDEMPTIONS_SCOPE,
  BROADCASTER_REDEMPTIONS_TOKEN_KEY,
  TWITCH_BROADCASTER_GRANTS_KEY,
  recordOAuthValidationEntry
} from "./validation.ts";

export { TWITCH_BROADCASTER_GRANTS_KEY };

/** Allowlisted per-feature broadcaster scopes for least-privilege EventSub authorization. */
export const BROADCASTER_FEATURE_SCOPES: Readonly<Record<string, string>> = Object.freeze({
  core: "channel:bot",
  mentions: "channel:bot",
  redemptions: BROADCASTER_REDEMPTIONS_SCOPE
});

/** Scopes every bot authorization requests (chat read/write + reading the bot's own usable emotes). */
export const BOT_BASE_SCOPES: readonly string[] = Object.freeze([
  "user:read:chat",
  "user:write:chat",
  "user:bot",
  "user:read:emotes"
]);

/**
 * Allowlisted optional per-feature bot scopes. The bot token is replaced on every
 * authorization, so previously granted feature scopes are re-requested to avoid
 * silently dropping another feature's permission.
 */
export const BOT_FEATURE_SCOPES: Readonly<Record<string, string>> = Object.freeze({
  follows: "moderator:read:followers",
  emotes: "user:read:emotes"
});

async function loadGrantedBotFeatureScopes(env: TwitchEnvironment): Promise<string[]> {
  const tokensKv = getTokensKv(env);
  if (typeof tokensKv?.get !== "function") {
    return [];
  }
  try {
    const stored = await tokensKv.get("bot_oauth", "json");
    const raw = stored?.scope;
    const scopes = Array.isArray(raw)
      ? raw.map(String)
      : typeof raw === "string"
        ? raw.split(/\s+/)
        : [];
    const allowed = new Set(Object.values(BOT_FEATURE_SCOPES));
    return scopes.filter(scope => allowed.has(scope));
  } catch {
    return [];
  }
}

interface ParsedOAuthState {
  readonly flow: "bot" | "broadcaster";
  readonly scope?: string;
  readonly feature?: string;
  readonly returnTo?: string;
}

export function sanitizeOAuthReturnTo(raw: string | null | undefined): string | undefined {
  if (typeof raw !== "string") {
    return undefined;
  }
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.length > 200 ||
    !trimmed.startsWith("/admin") ||
    trimmed.startsWith("//") ||
    /[\r\n\\]/.test(trimmed)
  ) {
    return undefined;
  }
  return trimmed;
}

function parseStoredOAuthState(raw: string): ParsedOAuthState | null {
  if (raw === "1") {
    return { flow: "bot" };
  }
  if (raw === "broadcaster") {
    return { flow: "broadcaster", scope: "channel:bot channel:read:redemptions" };
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed && (parsed.flow === "bot" || parsed.flow === "broadcaster")) {
      return {
        flow: parsed.flow,
        scope: typeof parsed.scope === "string" ? parsed.scope : undefined,
        feature: typeof parsed.feature === "string" ? parsed.feature : undefined,
        returnTo: sanitizeOAuthReturnTo(typeof parsed.returnTo === "string" ? parsed.returnTo : undefined)
      };
    }
  } catch {
    // Malformed state.
  }
  return null;
}

async function createOAuthRedirect(
  env: TwitchEnvironment,
  stateValue: string,
  scope: string
): Promise<Response> {
  getTwitchIdentity(env);
  requireConfiguredString(env.TWITCH_CLIENT_ID, "TWITCH_CLIENT_ID");
  requireConfiguredString(env.TWITCH_REDIRECT_URI, "TWITCH_REDIRECT_URI");
  const tokensKv = getTokensKv(env);
  requireBindingMethod(tokensKv, getTokensKvBindingName(env), "put", "kv_namespaces");
  const bytes = crypto.getRandomValues(
    new Uint8Array(32)
  );

  const state = Array.from(bytes)
    .map(byte =>
      byte.toString(16).padStart(2, "0")
    )
    .join("");

  await tokensKv!.put(
    `oauth_state:${state}`,
    stateValue,
    {
      expirationTtl: 600
    }
  );

  const url = new URL(
    "https://id.twitch.tv/oauth2/authorize"
  );

  url.searchParams.set(
    "client_id",
    env.TWITCH_CLIENT_ID
  );

  url.searchParams.set(
    "redirect_uri",
    env.TWITCH_REDIRECT_URI
  );

  url.searchParams.set(
    "response_type",
    "code"
  );

  url.searchParams.set(
    "scope",
    scope
  );

  url.searchParams.set("state", state);
  url.searchParams.set("force_verify", "true");

  return Response.redirect(url.toString(), 302);
}

// Authorization-code state, bot-account validation, and token persistence are unchanged.
export async function startOAuth(
  env: TwitchEnvironment,
  requestUrl?: URL
): Promise<Response> {
  const returnTo = sanitizeOAuthReturnTo(requestUrl?.searchParams.get("return_to"));
  const rawFeature = requestUrl?.searchParams.get("feature")?.trim() || "";
  const featureScope = rawFeature ? BOT_FEATURE_SCOPES[rawFeature] : undefined;
  if (rawFeature && !featureScope) {
    return textResponse("Unknown OAuth feature.", 400);
  }

  const scopes = new Set<string>(BOT_BASE_SCOPES);
  for (const scope of await loadGrantedBotFeatureScopes(env)) {
    scopes.add(scope);
  }
  if (featureScope) {
    scopes.add(featureScope);
  }

  const stateValue = returnTo || rawFeature
    ? JSON.stringify({
        flow: "bot",
        ...(rawFeature ? { feature: rawFeature } : {}),
        ...(returnTo ? { returnTo } : {})
      })
    : "1";
  return createOAuthRedirect(env, stateValue, [...scopes].join(" "));
}

/**
 * Broadcaster authorization for EventSub webhooks and Channel Points reward listing.
 * Supports optional `?feature=core` / `?feature=mentions` (`channel:bot`) or
 * `?feature=redemptions` (`channel:read:redemptions`) for per-feature least-privilege
 * authorization, while preserving the combined flow when called without parameters.
 * Flows granting only `channel:bot` still discard the broadcaster token immediately;
 * flows granting `channel:read:redemptions` persist a read-only broadcaster token in
 * `MICHANBOT_TOKENS` so `/admin` can list the channel's custom rewards from Twitch.
 */
export async function startBroadcasterOAuth(
  env: TwitchEnvironment,
  requestUrl?: URL
): Promise<Response> {
  const rawFeature = requestUrl?.searchParams.get("feature")?.trim() || "";
  const returnTo = sanitizeOAuthReturnTo(requestUrl?.searchParams.get("return_to"));

  if (rawFeature) {
    const scope = BROADCASTER_FEATURE_SCOPES[rawFeature];
    if (!scope) {
      return textResponse("Unknown OAuth feature.", 400);
    }
    const stateValue = JSON.stringify({
      flow: "broadcaster",
      scope,
      feature: rawFeature,
      ...(returnTo ? { returnTo } : {})
    });
    return createOAuthRedirect(env, stateValue, scope);
  }

  const defaultScope = "channel:bot channel:read:redemptions";
  const stateValue = returnTo
    ? JSON.stringify({ flow: "broadcaster", scope: defaultScope, returnTo })
    : "broadcaster";
  return createOAuthRedirect(env, stateValue, defaultScope);
}

async function recordBroadcasterGrants(
  env: TwitchEnvironment,
  grantedScopes: readonly string[]
): Promise<void> {
  if (
    grantedScopes.length === 0 ||
    typeof env.TWITCH_CONFIG?.get !== "function" ||
    typeof env.TWITCH_CONFIG?.put !== "function"
  ) {
    return;
  }
  let existing: Record<string, number> = {};
  try {
    const raw = await env.TWITCH_CONFIG.get(TWITCH_BROADCASTER_GRANTS_KEY);
    if (typeof raw === "string" && raw.trim()) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        existing = parsed as Record<string, number>;
      }
    }
  } catch {
    existing = {};
  }
  const now = Date.now();
  for (const scope of grantedScopes) {
    const trimmed = scope.trim();
    if (trimmed) {
      existing[trimmed] = now;
    }
  }
  await env.TWITCH_CONFIG.put(TWITCH_BROADCASTER_GRANTS_KEY, JSON.stringify(existing));
}

// ============================================================
// COMPLETE OAUTH AUTHORIZATION
// ============================================================

export async function finishOAuth(url: URL, env: TwitchEnvironment): Promise<Response> {
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");

  if (!code || !state) {
    return textResponse(
      "Missing OAuth code or state.",
      400
    );
  }

  const tokensKv = getTokensKv(env);
  const tokensKvName = getTokensKvBindingName(env);
  requireBindingMethod(tokensKv, tokensKvName, "get", "kv_namespaces");
  const stateKey = `oauth_state:${state}`;

  const validState =
    await tokensKv!.get(stateKey);

  if (!validState) {
    return textResponse(
      "Invalid or expired OAuth state.",
      400
    );
  }

  const parsedState = parseStoredOAuthState(validState);
  if (!parsedState) {
    return textResponse(
      "Invalid or expired OAuth state.",
      400
    );
  }

  const isBroadcasterFlow = parsedState.flow === "broadcaster";

  // Do not consume a valid one-time state if this deployment cannot exchange it.
  const accountIdentity = getTwitchIdentity(env);
  requireConfiguredString(env.TWITCH_CLIENT_ID, "TWITCH_CLIENT_ID");
  requireConfiguredString(env.TWITCH_CLIENT_SECRET, "TWITCH_CLIENT_SECRET");
  requireConfiguredString(env.TWITCH_REDIRECT_URI, "TWITCH_REDIRECT_URI");
  requireBindingMethod(tokensKv, tokensKvName, "delete", "kv_namespaces");
  const requestedBroadcasterScopes = isBroadcasterFlow
    ? (parsedState.scope || "channel:bot channel:read:redemptions").split(/\s+/).filter(Boolean)
    : [];
  const mayStoreBroadcasterToken =
    isBroadcasterFlow && requestedBroadcasterScopes.includes(BROADCASTER_REDEMPTIONS_SCOPE);
  if (!isBroadcasterFlow || mayStoreBroadcasterToken) {
    requireBindingMethod(tokensKv, tokensKvName, "put", "kv_namespaces");
  }

  await tokensKv!.delete(stateKey);

  const body = new URLSearchParams({
    client_id: env.TWITCH_CLIENT_ID,
    client_secret: env.TWITCH_CLIENT_SECRET,
    code,
    grant_type: "authorization_code",
    redirect_uri: env.TWITCH_REDIRECT_URI
  });

  const response = await fetch(
    "https://id.twitch.tv/oauth2/token",
    {
      method: "POST",
      body
    }
  );

  if (!response.ok) {
    return textResponse(
      "Twitch OAuth exchange failed.",
      502
    );
  }

  const data = await response.json() as OAuthExchange;

  // Validate that the expected Twitch account authorized the application.
  const validation = await fetch(
    "https://id.twitch.tv/oauth2/validate",
    {
      headers: {
        Authorization:
          `OAuth ${data.access_token}`
      }
    }
  );

  if (!validation.ok) {
    return textResponse(
      "Unable to validate Twitch account.",
      502
    );
  }

  const identity = await validation.json() as ValidatedIdentity;
  const validatedNow = Date.now();

  if (
    typeof identity.client_id === "string" &&
    identity.client_id.trim() &&
    identity.client_id.trim() !== env.TWITCH_CLIENT_ID.trim()
  ) {
    return textResponse(
      "OAuth token belongs to a different Twitch application.",
      403
    );
  }

  if (isBroadcasterFlow) {
    if (
      identity.user_id !== accountIdentity.broadcasterId ||
      identity.login?.toLowerCase() !==
        accountIdentity.broadcasterLogin
    ) {
      return textResponse(
        `Wrong Twitch account. Please authorize as ${accountIdentity.broadcasterLogin}.`,
        403
      );
    }

    const grantedScopes = Array.isArray(identity.scopes) && identity.scopes.length > 0
      ? identity.scopes
      : requestedBroadcasterScopes;

    // Record non-secret scope grant metadata.
    await recordBroadcasterGrants(env, grantedScopes);

    // Persist the read-only broadcaster token only when channel:read:redemptions
    // was granted so /admin can fetch custom Channel Points rewards from Twitch.
    // Flows granting only channel:bot discard the token immediately.
    const shouldStoreRedemptionsToken =
      grantedScopes.includes(BROADCASTER_REDEMPTIONS_SCOPE) &&
      typeof data.access_token === "string" &&
      data.access_token.trim().length > 0 &&
      typeof tokensKv?.put === "function";

    if (shouldStoreRedemptionsToken) {
      const expiresInSeconds =
        typeof data.expires_in === "number" && Number.isFinite(data.expires_in) && data.expires_in > 0
          ? data.expires_in
          : typeof identity.expires_in === "number" && Number.isFinite(identity.expires_in) && identity.expires_in > 0
            ? identity.expires_in
            : null;
      await tokensKv!.put(
        BROADCASTER_REDEMPTIONS_TOKEN_KEY,
        JSON.stringify({
          access_token: data.access_token,
          ...(typeof data.refresh_token === "string" && data.refresh_token.trim()
            ? { refresh_token: data.refresh_token }
            : {}),
          ...(expiresInSeconds !== null
            ? { expires_at: validatedNow + expiresInSeconds * 1000 }
            : {}),
          scope: grantedScopes,
          user_id: accountIdentity.broadcasterId,
          validated_at: validatedNow
        })
      );
      await recordOAuthValidationEntry(
        env,
        "broadcasterRedemptions",
        Object.freeze({
          status: "valid",
          reason: null,
          checkedAt: validatedNow,
          lastValidAt: validatedNow,
          userId: accountIdentity.broadcasterId
        })
      );
    }

    if (parsedState.returnTo) {
      return Response.redirect(`${url.origin}${parsedState.returnTo}`, 302);
    }

    if (shouldStoreRedemptionsToken) {
      return textResponse(
        `Broadcaster (${accountIdentity.broadcasterLogin}) authorized ${grantedScopes.join(" and ")} successfully! Read-only Channel Points token stored for /admin reward listing.`
      );
    }

    return textResponse(
      `Broadcaster (${accountIdentity.broadcasterLogin}) authorized ${grantedScopes.join(" and ")} successfully! No broadcaster token was stored.`
    );
  }

  if (
    identity.user_id !== accountIdentity.botId ||
    identity.login?.toLowerCase() !==
      accountIdentity.botLogin
  ) {
    return textResponse(
      `Wrong Twitch account. Please authorize as ${accountIdentity.botLogin}.`,
      403
    );
  }

  const botScopes = Array.isArray(identity.scopes) && identity.scopes.length > 0
    ? identity.scopes
    : data.scope;

  await tokensKv!.put(
    BOT_OAUTH_TOKEN_KEY,
    JSON.stringify({
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at:
        validatedNow + data.expires_in * 1000,
      scope: botScopes,
      user_id: accountIdentity.botId,
      validated_at: validatedNow
    })
  );
  await recordOAuthValidationEntry(
    env,
    "bot",
    Object.freeze({
      status: "valid",
      reason: null,
      checkedAt: validatedNow,
      lastValidAt: validatedNow,
      userId: accountIdentity.botId
    })
  );

  if (parsedState.returnTo) {
    return Response.redirect(`${url.origin}${parsedState.returnTo}`, 302);
  }

  return textResponse(
    `Bot (${accountIdentity.botLogin}) OAuth connected successfully!`
  );
}
