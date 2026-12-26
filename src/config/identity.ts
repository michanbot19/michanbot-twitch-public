import type { TwitchEnvironment } from "../types.ts";

export interface TwitchIdentity {
  readonly broadcasterId: string;
  readonly broadcasterLogin: string;
  readonly botId: string;
  readonly botLogin: string;
}

type IdentityBinding = Pick<
  TwitchEnvironment,
  "TWITCH_BROADCASTER_ID" |
  "TWITCH_BROADCASTER_LOGIN" |
  "TWITCH_BOT_ID" |
  "TWITCH_BOT_LOGIN"
>;

function requireAccountValue(value: unknown, name: keyof IdentityBinding, pattern: RegExp): string {
  if (typeof value !== "string" || !pattern.test(value)) {
    throw new Error(
      `${name} is missing or invalid. Set vars.${name} in wrangler.jsonc ` +
      "to the Twitch account's numeric ID or lowercase login, then redeploy. " +
      "Update the corresponding identity in michanbot-brain before switching accounts."
    );
  }
  return value;
}

/**
 * Validate one consistent Twitch channel/bot identity from required Worker vars.
 * No hard-coded account fallback or module-global environment state.
 */
export function getTwitchIdentity(env: IdentityBinding): TwitchIdentity {
  const broadcasterId = requireAccountValue(env.TWITCH_BROADCASTER_ID, "TWITCH_BROADCASTER_ID", /^[1-9][0-9]*$/);
  const broadcasterLogin = requireAccountValue(env.TWITCH_BROADCASTER_LOGIN, "TWITCH_BROADCASTER_LOGIN", /^[a-z0-9_]{1,25}$/);
  const botId = requireAccountValue(env.TWITCH_BOT_ID, "TWITCH_BOT_ID", /^[1-9][0-9]*$/);
  const botLogin = requireAccountValue(env.TWITCH_BOT_LOGIN, "TWITCH_BOT_LOGIN", /^[a-z0-9_]{1,25}$/);

  if (broadcasterId === botId || broadcasterLogin === botLogin) {
    throw new Error(
      "TWITCH_BROADCASTER_* and TWITCH_BOT_* must identify separate Twitch accounts. " +
      "Update the account vars in wrangler.jsonc and verify the matching Brain configuration."
    );
  }

  return { broadcasterId, broadcasterLogin, botId, botLogin };
}

/** KV key in TWITCH_CONFIG storing non-secret channel/bot identity resolved via /setup. */
export const TWITCH_IDENTITY_KV_KEY = "identity";

/** KV key in TWITCH_CONFIG storing the deployed HTTPS /oauth/callback URI saved via /setup. */
export const TWITCH_REDIRECT_URI_KV_KEY = "redirect_uri";

export function hasConfiguredIdentityVars(env: Partial<IdentityBinding>): boolean {
  try {
    const resolved = getTwitchIdentity({
      TWITCH_BROADCASTER_ID: env.TWITCH_BROADCASTER_ID || "",
      TWITCH_BROADCASTER_LOGIN: env.TWITCH_BROADCASTER_LOGIN || "",
      TWITCH_BOT_ID: env.TWITCH_BOT_ID || "",
      TWITCH_BOT_LOGIN: env.TWITCH_BOT_LOGIN || ""
    });
    return (
      !resolved.broadcasterLogin.startsWith("replace_") &&
      !resolved.botLogin.startsWith("replace_")
    );
  } catch {
    return false;
  }
}

export function isConfiguredRedirectUri(value: unknown): value is string {
  if (typeof value !== "string" || !value.trim()) return false;
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== "https:" || parsed.pathname !== "/oauth/callback") return false;
    if (parsed.search || parsed.hash) return false;
    if (/(?:^|\.)your-|replace[-_]/i.test(parsed.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

export function parseStoredTwitchIdentity(raw: string | null | undefined): TwitchIdentity | null {
  if (typeof raw !== "string" || !raw.trim()) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return getTwitchIdentity({
      TWITCH_BROADCASTER_ID: typeof parsed.broadcasterId === "string" ? parsed.broadcasterId : "",
      TWITCH_BROADCASTER_LOGIN: typeof parsed.broadcasterLogin === "string" ? parsed.broadcasterLogin : "",
      TWITCH_BOT_ID: typeof parsed.botId === "string" ? parsed.botId : "",
      TWITCH_BOT_LOGIN: typeof parsed.botLogin === "string" ? parsed.botLogin : ""
    });
  } catch {
    return null;
  }
}

/**
 * Resolve effective Worker environment:
 * - Fast path (existing production deployments & tests): if all four identity vars
 *   and TWITCH_REDIRECT_URI are already set to valid non-placeholder values in env,
 *   returns env immediately with ZERO KV reads.
 * - Fallback path (/setup-configured deployments): ignores missing or template-placeholder
 *   vars and hydrates identity and/or redirect_uri from TWITCH_CONFIG KV (and derives
 *   HTTPS /oauth/callback from requestUrl when redirect_uri is still absent).
 *
 * Explicit valid env vars ALWAYS take precedence over KV.
 */
export async function resolveEffectiveEnv(
  env: TwitchEnvironment,
  requestUrl?: URL
): Promise<TwitchEnvironment> {
  const hasIdentityVars = hasConfiguredIdentityVars(env);
  const hasRedirectVar = isConfiguredRedirectUri(env.TWITCH_REDIRECT_URI);
  if (hasIdentityVars && hasRedirectVar) {
    return env;
  }

  let effective: TwitchEnvironment = env;

  if (!hasIdentityVars && typeof env.TWITCH_CONFIG?.get === "function") {
    const storedIdentity = parseStoredTwitchIdentity(
      await env.TWITCH_CONFIG.get(TWITCH_IDENTITY_KV_KEY)
    );
    if (storedIdentity) {
      effective = {
        ...effective,
        TWITCH_BROADCASTER_ID: storedIdentity.broadcasterId,
        TWITCH_BROADCASTER_LOGIN: storedIdentity.broadcasterLogin,
        TWITCH_BOT_ID: storedIdentity.botId,
        TWITCH_BOT_LOGIN: storedIdentity.botLogin
      };
    }
  }

  if (!hasRedirectVar) {
    let resolvedRedirect: string | null = null;
    if (typeof env.TWITCH_CONFIG?.get === "function") {
      const storedRedirect = await env.TWITCH_CONFIG.get(TWITCH_REDIRECT_URI_KV_KEY);
      if (isConfiguredRedirectUri(storedRedirect)) {
        resolvedRedirect = storedRedirect.trim();
      }
    }
    if (!resolvedRedirect && requestUrl && requestUrl.protocol === "https:") {
      resolvedRedirect = `${requestUrl.origin}/oauth/callback`;
    }
    if (resolvedRedirect) {
      effective = {
        ...effective,
        TWITCH_REDIRECT_URI: resolvedRedirect
      };
    }
  }

  return effective;
}
