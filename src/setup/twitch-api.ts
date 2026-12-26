import type { TwitchIdentity } from "../config/identity.ts";

const TWITCH_TOKEN_URL = "https://id.twitch.tv/oauth2/token";
const TWITCH_USERS_URL = "https://api.twitch.tv/helix/users";
const TWITCH_CHANNEL_EMOTES_URL = "https://api.twitch.tv/helix/chat/emotes";
const TWITCH_EVENTSUB_URL = "https://api.twitch.tv/helix/eventsub/subscriptions";
const TWITCH_LOGIN_PATTERN = /^[a-z0-9_]{1,25}$/;
const ASCII_EVENTSUB_SECRET_PATTERN = /^[\x20-\x7E]{10,100}$/;

export interface SafeEventSubSummary {
  readonly id: string;
  readonly type: string;
  readonly version: string;
  readonly status: string;
  readonly condition: Record<string, string>;
}

export interface TwitchUserProfile {
  readonly id: string;
  readonly login: string;
  readonly displayName: string;
  readonly avatarUrl: string | null;
}

/** Thrown when Twitch rejects EventSub creation with HTTP 403 due to missing user/broadcaster OAuth scope. */
export class EventSubPermissionError extends Error {
  readonly subscriptionType: string;
  constructor(subscriptionType: string, message: string) {
    super(message);
    this.name = "EventSubPermissionError";
    this.subscriptionType = subscriptionType;
  }
}

interface RawEventSubItem {
  id?: string;
  type?: string;
  version?: string;
  status?: string;
  condition?: Record<string, string>;
  transport?: {
    method?: string;
    callback?: string;
  };
}

export function isValidEventSubSecretFormat(secret: unknown): boolean {
  return typeof secret === "string" && ASCII_EVENTSUB_SECRET_PATTERN.test(secret);
}

export function normalizeLoginInput(value: unknown): string {
  return typeof value === "string"
    ? value.trim().replace(/^@+/, "").toLowerCase()
    : "";
}

/**
 * Mint a short-lived Twitch App Access Token (Client Credentials Grant).
 * Never log or return this token to the browser.
 */
export async function mintTwitchAppAccessToken(
  clientId: string,
  clientSecret: string,
  request: typeof fetch = fetch
): Promise<string> {
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: "client_credentials"
  });

  const response = await request(TWITCH_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body
  });

  if (!response.ok) {
    throw new Error(
      `Twitch rejected Client ID / Client Secret (HTTP ${response.status}). ` +
      "Verify your Twitch Developer Console app Client Type is Confidential and both secrets match."
    );
  }

  const data = await response.json() as { access_token?: string };
  if (typeof data.access_token !== "string" || !data.access_token.trim()) {
    throw new Error("Twitch did not return an App Access Token.");
  }

  return data.access_token;
}

/**
 * Resolve numeric Twitch user IDs from broadcaster and bot usernames using Helix.
 */
export async function resolveTwitchAccountsByLogin(
  clientId: string,
  appToken: string,
  broadcasterLoginInput: unknown,
  botLoginInput: unknown,
  request: typeof fetch = fetch
): Promise<TwitchIdentity> {
  const broadcasterLogin = normalizeLoginInput(broadcasterLoginInput);
  const botLogin = normalizeLoginInput(botLoginInput);

  if (!TWITCH_LOGIN_PATTERN.test(broadcasterLogin)) {
    throw new Error("Main Streamer username is invalid. Use the lowercase Twitch login (letters, numbers, underscores).");
  }
  if (!TWITCH_LOGIN_PATTERN.test(botLogin)) {
    throw new Error("Bot username is invalid. Use the lowercase Twitch login (letters, numbers, underscores).");
  }
  if (broadcasterLogin === botLogin) {
    throw new Error("Main Streamer and Bot must be two separate Twitch accounts.");
  }

  const url = new URL(TWITCH_USERS_URL);
  url.searchParams.append("login", broadcasterLogin);
  url.searchParams.append("login", botLogin);

  const response = await request(url.toString(), {
    headers: {
      Authorization: `Bearer ${appToken}`,
      "Client-Id": clientId
    }
  });

  if (!response.ok) {
    throw new Error(`Twitch user lookup failed (HTTP ${response.status}).`);
  }

  const payload = await response.json() as { data?: Array<{ id?: string; login?: string }> };
  const users = Array.isArray(payload.data) ? payload.data : [];
  const byLogin = new Map<string, string>();
  for (const user of users) {
    if (typeof user?.login === "string" && typeof user?.id === "string" && /^[1-9][0-9]*$/.test(user.id)) {
      byLogin.set(user.login.toLowerCase(), user.id);
    }
  }

  const broadcasterId = byLogin.get(broadcasterLogin);
  if (!broadcasterId) {
    throw new Error(`Could not find Twitch Main Streamer account "${broadcasterLogin}". Check the spelling.`);
  }

  const botId = byLogin.get(botLogin);
  if (!botId) {
    throw new Error(`Could not find Twitch Bot account "${botLogin}". Check the spelling.`);
  }

  if (broadcasterId === botId) {
    throw new Error("Main Streamer and Bot resolved to the same Twitch account ID.");
  }

  return {
    broadcasterId,
    broadcasterLogin,
    botId,
    botLogin
  };
}

function sanitizeTwitchAvatarUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("https://static-cdn.jtvnw.net/")) {
    return null;
  }
  return trimmed;
}

/**
 * Fetch public Twitch profile metadata (display name + CDN avatar URL) for numeric user IDs.
 */
export async function fetchTwitchUserProfiles(
  clientId: string,
  appToken: string,
  userIds: readonly string[],
  request: typeof fetch = fetch
): Promise<ReadonlyMap<string, TwitchUserProfile>> {
  const uniqueIds = Array.from(new Set(userIds.filter(id => /^[1-9][0-9]*$/.test(id))));
  const result = new Map<string, TwitchUserProfile>();
  if (uniqueIds.length === 0) {
    return result;
  }

  const url = new URL(TWITCH_USERS_URL);
  for (const id of uniqueIds) {
    url.searchParams.append("id", id);
  }

  const response = await request(url.toString(), {
    headers: {
      Authorization: `Bearer ${appToken}`,
      "Client-Id": clientId
    }
  });

  if (!response.ok) {
    throw new Error(`Twitch profile lookup failed (HTTP ${response.status}).`);
  }

  const payload = await response.json() as {
    data?: Array<{
      id?: string;
      login?: string;
      display_name?: string;
      profile_image_url?: string;
    }>;
  };
  const users = Array.isArray(payload.data) ? payload.data : [];
  for (const user of users) {
    if (typeof user?.id === "string" && typeof user?.login === "string") {
      result.set(user.id, {
        id: user.id,
        login: user.login.toLowerCase(),
        displayName: typeof user.display_name === "string" && user.display_name.trim()
          ? user.display_name.trim()
          : user.login,
        avatarUrl: sanitizeTwitchAvatarUrl(user.profile_image_url)
      });
    }
  }
  return result;
}

export interface TwitchChannelEmote {
  readonly code: string;
  readonly imageUrl: string | null;
  readonly emoteType: string;
  readonly tier: string;
}

/**
 * Fetch the broadcaster's channel emotes (code, CDN image URL, emote type, tier).
 * Uses Twitch's emoticons/v2 default/dark/2.0 CDN format (supports both animated and static emotes).
 */
export async function fetchTwitchChannelEmotes(
  clientId: string,
  appToken: string,
  broadcasterId: string,
  request: typeof fetch = fetch
): Promise<readonly TwitchChannelEmote[]> {
  if (!/^[1-9][0-9]*$/.test(broadcasterId)) {
    return Object.freeze([]);
  }

  const url = new URL(TWITCH_CHANNEL_EMOTES_URL);
  url.searchParams.set("broadcaster_id", broadcasterId);

  const response = await request(url.toString(), {
    headers: {
      Authorization: `Bearer ${appToken}`,
      "Client-Id": clientId
    }
  });

  if (!response.ok) {
    throw new Error(`Twitch channel emotes lookup failed (HTTP ${response.status}).`);
  }

  const payload = await response.json() as {
    data?: Array<{
      id?: string;
      name?: string;
      emote_type?: string;
      tier?: string;
      images?: { url_2x?: string; url_1x?: string };
    }>;
  };
  const items = Array.isArray(payload.data) ? payload.data : [];
  const seen = new Set<string>();
  const emotes: TwitchChannelEmote[] = [];
  for (const item of items) {
    const name = typeof item?.name === "string" ? item.name.trim() : "";
    const id = typeof item?.id === "string" ? item.id.trim() : "";
    if (!name || seen.has(name)) continue;
    seen.add(name);

    let imageUrl: string | null = null;
    // Prefer Twitch's v2 default/dark/2.0 URL when a safe emote ID is present (supports animated + dark theme),
    // falling back to validated images.url_2x / url_1x.
    if (/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
      imageUrl = `https://static-cdn.jtvnw.net/emoticons/v2/${id}/default/dark/2.0`;
    } else {
      imageUrl = sanitizeTwitchAvatarUrl(item?.images?.url_2x || item?.images?.url_1x);
    }

    emotes.push(Object.freeze({
      code: name,
      imageUrl,
      emoteType: typeof item?.emote_type === "string" ? item.emote_type.trim().toLowerCase() : "",
      tier: typeof item?.tier === "string" ? item.tier.trim() : ""
    }));
  }
  return Object.freeze(emotes);
}

/**
 * Fetch the broadcaster's channel emote image URLs keyed by exact emote code.
 * Uses Twitch's emoticons/v2 default/dark/2.0 CDN format (supports both animated and static emotes).
 */
export async function fetchTwitchChannelEmoteImages(
  clientId: string,
  appToken: string,
  broadcasterId: string,
  request: typeof fetch = fetch
): Promise<Readonly<Record<string, string>>> {
  const emotes = await fetchTwitchChannelEmotes(clientId, appToken, broadcasterId, request);
  const images: Record<string, string> = {};
  for (const emote of emotes) {
    if (emote.imageUrl) {
      images[emote.code] = emote.imageUrl;
    }
  }
  return Object.freeze(images);
}

export async function listEventSubSubscriptionsForCallback(
  clientId: string,
  appToken: string,
  callbackUrl: string,
  request: typeof fetch = fetch
): Promise<SafeEventSubSummary[]> {
  const response = await request(TWITCH_EVENTSUB_URL, {
    headers: {
      Authorization: `Bearer ${appToken}`,
      "Client-Id": clientId
    }
  });

  if (!response.ok) {
    throw new Error(`Unable to read Twitch EventSub subscriptions (HTTP ${response.status}).`);
  }

  const payload = await response.json() as { data?: RawEventSubItem[] };
  const items = Array.isArray(payload.data) ? payload.data : [];

  return items
    .filter(item => item?.transport?.method === "webhook" && item?.transport?.callback === callbackUrl)
    .map(item => ({
      id: String(item.id || ""),
      type: String(item.type || ""),
      version: String(item.version || ""),
      status: String(item.status || ""),
      condition: item.condition && typeof item.condition === "object" ? { ...item.condition } : {}
    }));
}

/**
 * Compare EventSub conditions, ignoring optional keys Twitch echoes back as
 * empty/null (e.g. channel points redemptions return `reward_id: ""` even when
 * the subscription was created with only `broadcaster_user_id`).
 */
function conditionsMatch(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const meaningful = (c: Record<string, unknown>) =>
    Object.keys(c).filter(key => c[key] !== undefined && c[key] !== null && c[key] !== "").sort();
  const keysA = meaningful(a);
  const keysB = meaningful(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key, idx) => key === keysB[idx] && String(a[key]) === String(b[key]));
}

async function deleteEventSubSubscription(
  clientId: string,
  appToken: string,
  subscriptionId: string,
  request: typeof fetch = fetch
): Promise<void> {
  const url = new URL(TWITCH_EVENTSUB_URL);
  url.searchParams.set("id", subscriptionId);
  await request(url.toString(), {
    method: "DELETE",
    headers: {
      Authorization: `Bearer ${appToken}`,
      "Client-Id": clientId
    }
  });
}

async function ensureSingleSubscription(
  clientId: string,
  appToken: string,
  existing: SafeEventSubSummary[],
  spec: {
    type: string;
    version: string;
    condition: Record<string, string>;
    callbackUrl: string;
    eventSubSecret: string;
  },
  request: typeof fetch = fetch
): Promise<SafeEventSubSummary> {
  const matching = existing.filter(
    sub =>
      sub.type === spec.type &&
      sub.version === spec.version &&
      conditionsMatch(sub.condition, spec.condition)
  );

  const active = matching.find(
    sub => sub.status === "enabled" || sub.status === "webhook_callback_verification_pending"
  );
  if (active) {
    return active;
  }

  // Clean up stale failed/revoked subscriptions for the exact same callback + condition.
  for (const stale of matching) {
    if (stale.id) {
      await deleteEventSubSubscription(clientId, appToken, stale.id, request);
    }
  }

  const response = await request(TWITCH_EVENTSUB_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${appToken}`,
      "Client-Id": clientId,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      type: spec.type,
      version: spec.version,
      condition: spec.condition,
      transport: {
        method: "webhook",
        callback: spec.callbackUrl,
        secret: spec.eventSubSecret
      }
    })
  });

  if (response.status === 409) {
    // Twitch says this type + condition already exists. Re-read and reuse it
    // instead of failing (covers condition-shape mismatches and races).
    const refreshed = await listEventSubSubscriptionsForCallback(clientId, appToken, spec.callbackUrl, request);
    const existingSub = refreshed.find(
      sub => sub.type === spec.type && sub.version === spec.version && conditionsMatch(sub.condition, spec.condition)
    ) || refreshed.find(sub => sub.type === spec.type && sub.version === spec.version);
    if (existingSub) {
      return existingSub;
    }
    throw new Error(
      `Twitch says a "${spec.type}" subscription already exists, but not for this Worker's callback ` +
      `(${spec.callbackUrl}). Remove the old subscription (e.g. from a previous Worker URL) and try again.`
    );
  }

  if (response.status === 403) {
    throw new EventSubPermissionError(
      spec.type,
      `Twitch rejected "${spec.type}" (HTTP 403: missing authorization). ` +
      "Complete the required Twitch account authorization first, then try again."
    );
  }

  if (!response.ok) {
    throw new Error(`Twitch rejected "${spec.type}" subscription (HTTP ${response.status}).`);
  }

  const createdPayload = await response.json() as { data?: RawEventSubItem[] };
  const created = createdPayload.data?.[0];
  return {
    id: String(created?.id || ""),
    type: String(created?.type || spec.type),
    version: String(created?.version || spec.version),
    status: String(created?.status || "webhook_callback_verification_pending"),
    condition: created?.condition && typeof created.condition === "object"
      ? { ...created.condition }
      : { ...spec.condition }
  };
}

/**
 * Ensure a single feature-specific EventSub webhook subscription exists and is active.
 */
export async function ensureEventSubSubscription(
  params: {
    clientId: string;
    appToken: string;
    eventSubSecret: string;
    callbackUrl: string;
    type: string;
    version: string;
    condition: Record<string, string>;
  },
  request: typeof fetch = fetch
): Promise<SafeEventSubSummary> {
  if (!isValidEventSubSecretFormat(params.eventSubSecret)) {
    throw new Error(
      "TWITCH_EVENTSUB_SECRET must be 10 to 100 printable ASCII characters. " +
      "Update it in Cloudflare Dashboard → Settings → Variables and Secrets."
    );
  }

  const existing = await listEventSubSubscriptionsForCallback(
    params.clientId,
    params.appToken,
    params.callbackUrl,
    request
  );

  return ensureSingleSubscription(
    params.clientId,
    params.appToken,
    existing,
    {
      type: params.type,
      version: params.version,
      condition: params.condition,
      callbackUrl: params.callbackUrl,
      eventSubSecret: params.eventSubSecret
    },
    request
  );
}

/**
 * Delete every webhook EventSub subscription of `type` pointing at this
 * Worker's callback (any status/condition). Used when a feature is switched
 * OFF so Twitch stops sending its events entirely. Returns the number removed.
 */
export async function removeEventSubSubscriptions(
  params: {
    clientId: string;
    appToken: string;
    callbackUrl: string;
    type: string;
  },
  request: typeof fetch = fetch
): Promise<number> {
  const existing = await listEventSubSubscriptionsForCallback(
    params.clientId,
    params.appToken,
    params.callbackUrl,
    request
  );
  let removed = 0;
  for (const sub of existing) {
    if (sub.type !== params.type || !sub.id) continue;
    const url = new URL(TWITCH_EVENTSUB_URL);
    url.searchParams.set("id", sub.id);
    const response = await request(url.toString(), {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${params.appToken}`,
        "Client-Id": params.clientId
      }
    });
    // 404 means it is already gone, which is the desired end state.
    if (!response.ok && response.status !== 404) {
      throw new Error(`Twitch refused to remove "${params.type}" subscription (HTTP ${response.status}).`);
    }
    removed += 1;
  }
  return removed;
}

export async function registerEventSubWebhooks(
  params: {
    clientId: string;
    appToken: string;
    eventSubSecret: string;
    callbackUrl: string;
    identity: TwitchIdentity;
    includeRedemptions: boolean;
  },
  request: typeof fetch = fetch
): Promise<SafeEventSubSummary[]> {
  if (!isValidEventSubSecretFormat(params.eventSubSecret)) {
    throw new Error(
      "TWITCH_EVENTSUB_SECRET must be 10 to 100 printable ASCII characters. " +
      "Update it in Cloudflare Dashboard → Settings → Variables and Secrets."
    );
  }

  const existing = await listEventSubSubscriptionsForCallback(
    params.clientId,
    params.appToken,
    params.callbackUrl,
    request
  );

  const results: SafeEventSubSummary[] = [];

  results.push(await ensureSingleSubscription(
    params.clientId,
    params.appToken,
    existing,
    {
      type: "channel.chat.message",
      version: "1",
      condition: {
        broadcaster_user_id: params.identity.broadcasterId,
        user_id: params.identity.botId
      },
      callbackUrl: params.callbackUrl,
      eventSubSecret: params.eventSubSecret
    },
    request
  ));

  if (params.includeRedemptions) {
    results.push(await ensureSingleSubscription(
      params.clientId,
      params.appToken,
      existing,
      {
        type: "channel.channel_points_custom_reward_redemption.add",
        version: "1",
        condition: {
          broadcaster_user_id: params.identity.broadcasterId
        },
        callbackUrl: params.callbackUrl,
        eventSubSecret: params.eventSubSecret
      },
      request
    ));
  }

  return results;
}
