import type { TwitchEnvironment } from "../types.ts";
import { getBrainService, getReplyQueue, getTokensKv } from "../config/bindings.ts";
import {
  getTwitchIdentity,
  hasConfiguredIdentityVars,
  isConfiguredRedirectUri,
  parseStoredTwitchIdentity,
  resolveEffectiveEnv,
  TWITCH_IDENTITY_KV_KEY,
  TWITCH_REDIRECT_URI_KV_KEY
} from "../config/identity.ts";
import { requireBindingMethod } from "../config/validation.ts";
import { MAX_PLATFORM_INSTRUCTIONS_LENGTH, TWITCH_INSTRUCTIONS_KEY } from "../platform-instructions.ts";
import { TWITCH_BROADCASTER_GRANTS_KEY } from "../oauth/handlers.ts";
import { clearObsoleteBroadcasterCredentials } from "../oauth/validation.ts";
import {
  clearSetupSessionCookie,
  createSetupSessionCookie,
  verifySetupCsrf,
  verifySetupSessionCookie,
  verifySetupToken
} from "./auth.ts";
import { isSetupAvailable, markSetupCompleted } from "./state.ts";
import {
  isValidEventSubSecretFormat,
  listEventSubSubscriptionsForCallback,
  mintTwitchAppAccessToken,
  registerEventSubWebhooks,
  resolveTwitchAccountsByLogin
} from "./twitch-api.ts";
import {
  readUiJsonBody,
  renderSetupUnlockHtml,
  renderSetupWizardHtml,
  uiHtmlResponse,
  uiJsonResponse,
  uiNotFoundResponse
} from "../ui/index.ts";

const setupJson = uiJsonResponse;
const setupHtml = uiHtmlResponse;
const notFound = uiNotFoundResponse;
const readJsonBody = readUiJsonBody;

async function loadBroadcasterGrants(
  env: Pick<TwitchEnvironment, "TWITCH_CONFIG">
): Promise<string[]> {
  if (typeof env.TWITCH_CONFIG?.get !== "function") {
    return [];
  }
  try {
    const raw = await env.TWITCH_CONFIG.get(TWITCH_BROADCASTER_GRANTS_KEY);
    if (typeof raw !== "string" || !raw.trim()) {
      return [];
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return [];
    }
    return Object.keys(parsed as Record<string, unknown>);
  } catch {
    return [];
  }
}

async function buildSetupStatus(env: TwitchEnvironment, url: URL, requestFn: typeof fetch): Promise<Record<string, unknown>> {
  const effectiveEnv = await resolveEffectiveEnv(env, url);
  const envRedirect = isConfiguredRedirectUri(env.TWITCH_REDIRECT_URI)
    ? env.TWITCH_REDIRECT_URI.trim()
    : null;
  const rawKvRedirect = !envRedirect && typeof env.TWITCH_CONFIG?.get === "function"
    ? await env.TWITCH_CONFIG.get(TWITCH_REDIRECT_URI_KV_KEY)
    : null;
  const kvRedirect = isConfiguredRedirectUri(rawKvRedirect) ? rawKvRedirect.trim() : null;
  const callbackUrl = envRedirect ?? kvRedirect ?? `${url.origin}/oauth/callback`;
  const callbackUrlSource = envRedirect ? "env" : (kvRedirect ? "kv" : "auto");
  const webhookUrl = `${url.origin}/twitch`;

  const hasClientId = typeof env.TWITCH_CLIENT_ID === "string" && env.TWITCH_CLIENT_ID.trim().length > 0;
  const hasClientSecret = typeof env.TWITCH_CLIENT_SECRET === "string" && env.TWITCH_CLIENT_SECRET.trim().length > 0;
  const hasEventSubSecret = typeof env.TWITCH_EVENTSUB_SECRET === "string" && env.TWITCH_EVENTSUB_SECRET.trim().length > 0;
  const identityControlledByEnv = hasConfiguredIdentityVars(env);

  let identityInfo: Record<string, unknown> = {
    configured: false,
    source: "none",
    editableInKv: !identityControlledByEnv
  };
  try {
    const identity = getTwitchIdentity(effectiveEnv);
    const isPlaceholder =
      identity.broadcasterLogin.startsWith("replace_") ||
      identity.botLogin.startsWith("replace_");
    if (!isPlaceholder) {
      identityInfo = {
        configured: true,
        source: identityControlledByEnv ? "env" : "kv",
        editableInKv: !identityControlledByEnv,
        broadcasterId: identity.broadcasterId,
        broadcasterLogin: identity.broadcasterLogin,
        botId: identity.botId,
        botLogin: identity.botLogin
      };
    }
  } catch {
    // Not configured yet.
  }

  let instructionsText = "";
  if (typeof env.TWITCH_CONFIG?.get === "function") {
    const raw = await env.TWITCH_CONFIG.get(TWITCH_INSTRUCTIONS_KEY);
    if (typeof raw === "string") {
      instructionsText = raw.trim();
    }
  }

  let botConnected = false;
  let botScopes: string[] = [];
  const tokensKv = getTokensKv(env);
  const replyQueue = getReplyQueue(env);
  const brainService = getBrainService(env);
  if (typeof tokensKv?.get === "function") {
    const stored = await tokensKv.get("bot_oauth", "json");
    if (stored && typeof stored.access_token === "string" && stored.access_token.trim().length > 0) {
      botConnected = true;
      if (Array.isArray(stored.scope)) {
        botScopes = stored.scope.map(String);
      } else if (typeof stored.scope === "string" && stored.scope.trim()) {
        botScopes = stored.scope.trim().split(/\s+/);
      }
    }
  }

  const broadcasterGrants = await loadBroadcasterGrants(env);
  const broadcasterAuthorized = broadcasterGrants.includes("channel:bot");

  const eventsub: Record<string, unknown> = { checked: false };
  if (hasClientId && hasClientSecret) {
    try {
      const appToken = await mintTwitchAppAccessToken(env.TWITCH_CLIENT_ID, env.TWITCH_CLIENT_SECRET, requestFn);
      const subs = await listEventSubSubscriptionsForCallback(env.TWITCH_CLIENT_ID, appToken, webhookUrl, requestFn);
      eventsub.checked = true;
      eventsub.chatMessage = subs.find(s => s.type === "channel.chat.message") || null;
      eventsub.redemptions = subs.find(s => s.type === "channel.channel_points_custom_reward_redemption.add") || null;
    } catch (error) {
      eventsub.checked = false;
      eventsub.error = error instanceof Error ? error.message : "Unable to check EventSub subscriptions.";
    }
  }

  return {
    workerOrigin: url.origin,
    callbackUrl,
    callbackUrlSource,
    webhookUrl,
    secrets: {
      clientId: hasClientId,
      clientSecret: hasClientSecret,
      eventSubSecret: hasEventSubSecret,
      eventSubSecretValidFormat: isValidEventSubSecretFormat(env.TWITCH_EVENTSUB_SECRET)
    },
    bindings: {
      tokensKv: typeof tokensKv?.get === "function" && typeof tokensKv?.put === "function",
      configKv: typeof env.TWITCH_CONFIG?.get === "function" && typeof env.TWITCH_CONFIG?.put === "function",
      remindersDb: typeof env.TWITCH_REMINDERS_DB?.prepare === "function",
      queue: typeof replyQueue?.send === "function",
      brain: typeof brainService?.generateText === "function"
    },
    identity: identityInfo,
    instructions: {
      configured: instructionsText.length > 0 && instructionsText.length <= MAX_PLATFORM_INSTRUCTIONS_LENGTH,
      length: instructionsText.length,
      text: instructionsText
    },
    botOAuth: {
      connected: botConnected,
      scopes: botScopes
    },
    broadcasterOAuth: {
      authorized: broadcasterAuthorized,
      grantedScopes: broadcasterGrants
    },
    eventsub
  };
}

/**
 * Handle all /setup and /setup/api/* requests.
 * Returns 404 Not Found whenever SETUP_TOKEN is absent/short or setup_completed is latched in D1.
 */
export async function handleSetupRequest(
  request: Request,
  url: URL,
  env: TwitchEnvironment,
  requestFn: typeof fetch = fetch
): Promise<Response> {
  if (!(await isSetupAvailable(env))) {
    return notFound();
  }

  const setupToken = env.SETUP_TOKEN as string;
  const path = url.pathname;

  if (path === "/setup" || path === "/setup/") {
    if (request.method !== "GET") {
      return setupJson({ error: "Method not allowed." }, 405);
    }
    const authenticated = await verifySetupSessionCookie(request, setupToken);
    return setupHtml(authenticated ? renderSetupWizardHtml() : renderSetupUnlockHtml());
  }

  if (path === "/setup/api/unlock") {
    if (request.method !== "POST") {
      return setupJson({ error: "Method not allowed." }, 405);
    }
    if (!verifySetupCsrf(request, url)) {
      return setupJson({ error: "Cross-origin setup request rejected." }, 403);
    }
    const body = await readJsonBody(request);
    const submitted = typeof body.token === "string" ? body.token : "";
    if (!(await verifySetupToken(submitted, setupToken))) {
      return setupJson({ error: "Invalid SETUP_TOKEN." }, 401);
    }
    const cookie = await createSetupSessionCookie(setupToken, url);
    return setupJson({ ok: true }, 200, { "Set-Cookie": cookie });
  }

  if (path === "/setup/api/logout") {
    if (request.method !== "POST") {
      return setupJson({ error: "Method not allowed." }, 405);
    }
    if (!verifySetupCsrf(request, url)) {
      return setupJson({ error: "Cross-origin setup request rejected." }, 403);
    }
    return setupJson({ ok: true }, 200, { "Set-Cookie": clearSetupSessionCookie(url) });
  }

  // All remaining /setup/api/* endpoints require an authenticated setup session cookie.
  if (!(await verifySetupSessionCookie(request, setupToken))) {
    return setupJson({ error: "Setup session expired or unauthenticated." }, 401);
  }

  if (request.method === "POST" && !verifySetupCsrf(request, url)) {
    return setupJson({ error: "Cross-origin setup request rejected." }, 403);
  }

  if (path === "/setup/api/status" && request.method === "GET") {
    const status = await buildSetupStatus(env, url, requestFn);
    return setupJson(status);
  }

  if (path === "/setup/api/identity" && request.method === "POST") {
    try {
      if (hasConfiguredIdentityVars(env)) {
        return setupJson({
          error: "Twitch accounts are controlled by Wrangler environment variables (TWITCH_BROADCASTER_* / TWITCH_BOT_*). Edit your Wrangler config to change them, or remove those vars to manage accounts in KV via /setup."
        }, 409);
      }
      if (!env.TWITCH_CLIENT_ID?.trim() || !env.TWITCH_CLIENT_SECRET?.trim()) {
        return setupJson({
          error: "Set TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET in Cloudflare Secrets (Step 1) first."
        }, 400);
      }
      requireBindingMethod(env.TWITCH_CONFIG, "TWITCH_CONFIG", "put", "kv_namespaces");
      const body = await readJsonBody(request);
      const previousIdentity = typeof env.TWITCH_CONFIG?.get === "function"
        ? parseStoredTwitchIdentity(await env.TWITCH_CONFIG.get(TWITCH_IDENTITY_KV_KEY))
        : null;
      const appToken = await mintTwitchAppAccessToken(env.TWITCH_CLIENT_ID, env.TWITCH_CLIENT_SECRET, requestFn);
      const identity = await resolveTwitchAccountsByLogin(
        env.TWITCH_CLIENT_ID,
        appToken,
        body.broadcasterLogin,
        body.botLogin,
        requestFn
      );
      await env.TWITCH_CONFIG.put!(TWITCH_IDENTITY_KV_KEY, JSON.stringify(identity));
      if (url.protocol === "https:") {
        await env.TWITCH_CONFIG.put!(TWITCH_REDIRECT_URI_KV_KEY, `${url.origin}/oauth/callback`);
      }
      const broadcasterCredentialsCleared = await clearObsoleteBroadcasterCredentials(env, {
        previousBroadcasterId: previousIdentity?.broadcasterId,
        nextBroadcasterId: identity.broadcasterId
      });
      return setupJson({ ok: true, identity, broadcasterCredentialsCleared });
    } catch (error) {
      return setupJson({ error: error instanceof Error ? error.message : "Failed to save Twitch accounts." }, 400);
    }
  }

  if (path === "/setup/api/instructions" && request.method === "POST") {
    try {
      requireBindingMethod(env.TWITCH_CONFIG, "TWITCH_CONFIG", "put", "kv_namespaces");
      const body = await readJsonBody(request);
      const text = typeof body.instructions === "string" ? body.instructions.trim() : "";
      if (!text) {
        return setupJson({ error: "Instructions cannot be empty." }, 400);
      }
      if (text.length > MAX_PLATFORM_INSTRUCTIONS_LENGTH) {
        return setupJson({
          error: `Instructions exceed the ${MAX_PLATFORM_INSTRUCTIONS_LENGTH}-character limit.`
        }, 400);
      }
      await env.TWITCH_CONFIG.put!(TWITCH_INSTRUCTIONS_KEY, text);
      return setupJson({ ok: true, length: text.length });
    } catch (error) {
      return setupJson({ error: error instanceof Error ? error.message : "Failed to save instructions." }, 400);
    }
  }

  if (path === "/setup/api/eventsub" && request.method === "POST") {
    try {
      if (!env.TWITCH_CLIENT_ID?.trim() || !env.TWITCH_CLIENT_SECRET?.trim() || !env.TWITCH_EVENTSUB_SECRET?.trim()) {
        return setupJson({
          error: "Set TWITCH_CLIENT_ID, TWITCH_CLIENT_SECRET, and TWITCH_EVENTSUB_SECRET in Cloudflare Secrets (Step 1) first."
        }, 400);
      }
      const effectiveEnv = await resolveEffectiveEnv(env, url);
      const identity = getTwitchIdentity(effectiveEnv);
      const body = await readJsonBody(request);
      const includeRedemptions = body.includeRedemptions === true;
      const appToken = await mintTwitchAppAccessToken(env.TWITCH_CLIENT_ID, env.TWITCH_CLIENT_SECRET, requestFn);
      const subscriptions = await registerEventSubWebhooks(
        {
          clientId: env.TWITCH_CLIENT_ID,
          appToken,
          eventSubSecret: env.TWITCH_EVENTSUB_SECRET,
          callbackUrl: `${url.origin}/twitch`,
          identity,
          includeRedemptions
        },
        requestFn
      );
      return setupJson({ ok: true, subscriptions });
    } catch (error) {
      return setupJson({ error: error instanceof Error ? error.message : "EventSub registration failed." }, 400);
    }
  }

  if (path === "/setup/api/complete" && request.method === "POST") {
    try {
      const body = await readJsonBody(request);
      const force = body.force === true;

      if (!force) {
        const status = await buildSetupStatus(env, url, requestFn) as {
          secrets: { clientId: boolean; clientSecret: boolean; eventSubSecret: boolean; eventSubSecretValidFormat: boolean };
          identity: { configured: boolean };
          instructions: { configured: boolean };
          botOAuth: { connected: boolean };
          broadcasterOAuth: { authorized: boolean };
          eventsub: { checked: boolean; chatMessage?: { status?: string } | null; error?: string };
        };
        const missing: string[] = [];
        if (!status.secrets.clientId || !status.secrets.clientSecret || !status.secrets.eventSubSecret || !status.secrets.eventSubSecretValidFormat) {
          missing.push("Step 1 (Cloudflare Secrets)");
        }
        if (!status.identity.configured) missing.push("Step 2 (Twitch Accounts)");
        if (!status.instructions.configured) missing.push("Step 3 (Instructions)");
        if (!status.botOAuth.connected) missing.push("Step 4A (Bot OAuth)");
        if (!status.broadcasterOAuth.authorized) missing.push("Step 4B (Main Streamer OAuth)");
        const chatEventSubEnabled = status.eventsub.checked && status.eventsub.chatMessage?.status === "enabled";
        if (!chatEventSubEnabled) {
          missing.push(
            status.eventsub.error
              ? `Step 5 (Chat EventSub verification failed: ${status.eventsub.error})`
              : "Step 5 (Chat EventSub channel.chat.message not enabled)"
          );
        }
        if (missing.length > 0) {
          return setupJson({
            error: `Setup appears incomplete (${missing.join(", ")}). Complete those steps first or confirm to lock anyway.`,
            missing
          }, 409);
        }
      }

      await markSetupCompleted(env);
      return setupJson({ ok: true, destroyed: true }, 200, {
        "Set-Cookie": clearSetupSessionCookie(url)
      });
    } catch (error) {
      return setupJson({ error: error instanceof Error ? error.message : "Failed to lock setup." }, 500);
    }
  }

  return notFound();
}
