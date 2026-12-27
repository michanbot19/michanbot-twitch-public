import type { TwitchEnvironment } from "../types.ts";
import { getTokensKv } from "../config/bindings.ts";
import { getTwitchIdentity } from "../config/identity.ts";
import {
  BroadcasterRedemptionsTokenError,
  getBroadcasterRedemptionsAccessToken
} from "../oauth/token.ts";
import { revokeStoredOAuthTokenIfCurrent } from "../oauth/validation.ts";

const TWITCH_CUSTOM_REWARDS_URL = "https://api.twitch.tv/helix/channel_points/custom_rewards";
const TWITCH_TIMEOUT_MS = 8000;
const HEX_COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const MAX_TWITCH_PROMPT_LENGTH = 300;

export interface TwitchChannelReward {
  readonly id: string;
  readonly title: string;
  readonly cost: number;
  readonly twitchPrompt: string;
  readonly imageUrl: string | null;
  readonly backgroundColor: string | null;
  readonly isEnabled: boolean;
  readonly isPaused: boolean;
  readonly isUserInputRequired: boolean;
}

export type ChannelRewardsStatus =
  | "ok"
  | "needs_auth"
  | "not_affiliate"
  | "unconfigured"
  | "error";

export interface ChannelRewardsLoadResult {
  readonly status: ChannelRewardsStatus;
  readonly checked: boolean;
  readonly rewards: readonly TwitchChannelReward[];
  readonly tokenStored: boolean;
  readonly error: string | null;
}

interface RawCustomReward {
  id?: unknown;
  title?: unknown;
  cost?: unknown;
  prompt?: unknown;
  background_color?: unknown;
  is_enabled?: unknown;
  is_paused?: unknown;
  is_user_input_required?: unknown;
  image?: {
    url_1x?: unknown;
    url_2x?: unknown;
    url_4x?: unknown;
  } | null;
  default_image?: {
    url_1x?: unknown;
    url_2x?: unknown;
    url_4x?: unknown;
  } | null;
}

function sanitizeRewardImageUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("https://static-cdn.jtvnw.net/")) {
    return null;
  }
  return trimmed;
}

function sanitizeHexColor(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return HEX_COLOR_PATTERN.test(trimmed) ? trimmed : null;
}

function parseCustomRewardsPayload(payload: unknown): readonly TwitchChannelReward[] {
  const data = (payload as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) {
    return Object.freeze([]);
  }

  const seen = new Set<string>();
  const rewards: TwitchChannelReward[] = [];
  for (const rawItem of data) {
    if (!rawItem || typeof rawItem !== "object") continue;
    const item = rawItem as RawCustomReward;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const title = typeof item.title === "string" ? item.title.trim() : "";
    if (!id || !title || seen.has(id)) continue;
    seen.add(id);

    const rawCost = typeof item.cost === "number" && Number.isFinite(item.cost) && item.cost >= 0
      ? Math.floor(item.cost)
      : 0;
    const twitchPrompt = typeof item.prompt === "string"
      ? item.prompt.replace(/\s+/g, " ").trim().slice(0, MAX_TWITCH_PROMPT_LENGTH)
      : "";
    const imageUrl =
      sanitizeRewardImageUrl(item.image?.url_2x) ||
      sanitizeRewardImageUrl(item.image?.url_1x) ||
      sanitizeRewardImageUrl(item.default_image?.url_2x) ||
      sanitizeRewardImageUrl(item.default_image?.url_1x);

    rewards.push(Object.freeze({
      id,
      title,
      cost: rawCost,
      twitchPrompt,
      imageUrl,
      backgroundColor: sanitizeHexColor(item.background_color),
      isEnabled: item.is_enabled !== false,
      isPaused: item.is_paused === true,
      isUserInputRequired: item.is_user_input_required === true
    }));
  }

  return Object.freeze(rewards);
}

type RawFetchOutcome =
  | { readonly kind: "ok"; readonly rewards: readonly TwitchChannelReward[] }
  | { readonly kind: "unauthorized"; readonly message: string }
  | { readonly kind: "not_affiliate"; readonly message: string }
  | { readonly kind: "forbidden"; readonly message: string }
  | { readonly kind: "error"; readonly status: number; readonly message: string };

async function readTwitchErrorMessage(response: Response): Promise<string> {
  try {
    const body = await response.json() as { message?: unknown };
    if (typeof body?.message === "string" && body.message.trim()) {
      return body.message.trim();
    }
  } catch {
    // Non-JSON error body.
  }
  return "";
}

async function fetchCustomRewardsOnce(
  clientId: string,
  broadcasterAccessToken: string,
  broadcasterId: string,
  request: typeof fetch
): Promise<RawFetchOutcome> {
  const url = new URL(TWITCH_CUSTOM_REWARDS_URL);
  url.searchParams.set("broadcaster_id", broadcasterId);

  const response = await request(url.toString(), {
    headers: {
      Authorization: `Bearer ${broadcasterAccessToken}`,
      "Client-Id": clientId
    },
    signal: AbortSignal.timeout(TWITCH_TIMEOUT_MS)
  });

  if (response.ok) {
    const payload = await response.json();
    return {
      kind: "ok",
      rewards: parseCustomRewardsPayload(payload)
    };
  }

  const twitchMessage = await readTwitchErrorMessage(response);
  if (response.status === 401) {
    return { kind: "unauthorized", message: twitchMessage };
  }
  if (response.status === 403) {
    if (/affiliate|partner/i.test(twitchMessage)) {
      return { kind: "not_affiliate", message: twitchMessage };
    }
    return { kind: "forbidden", message: twitchMessage };
  }

  return {
    kind: "error",
    status: response.status,
    message: twitchMessage
  };
}

/**
 * Fetch the broadcaster's custom Channel Points rewards via Twitch's Helix
 * `GET /helix/channel_points/custom_rewards` endpoint using the stored read-only
 * `broadcaster_redemptions_oauth` token (`channel:read:redemptions`).
 *
 * Returns a non-throwing structured status so `/admin` can render either the
 * live channel rewards list, an authorization prompt, an Affiliate/Partner note,
 * or a graceful fallback when Twitch is unreachable.
 */
export async function loadTwitchChannelRewards(
  env: TwitchEnvironment,
  options: {
    broadcasterId?: string;
    request?: typeof fetch;
  } = {}
): Promise<ChannelRewardsLoadResult> {
  const request = options.request ?? fetch;

  let broadcasterId = options.broadcasterId?.trim() || "";
  if (!broadcasterId) {
    try {
      broadcasterId = getTwitchIdentity(env).broadcasterId;
    } catch {
      broadcasterId = "";
    }
  }

  const clientId = typeof env.TWITCH_CLIENT_ID === "string" ? env.TWITCH_CLIENT_ID.trim() : "";
  const tokensKv = getTokensKv(env);
  if (
    !/^[1-9][0-9]*$/.test(broadcasterId) ||
    !clientId ||
    typeof tokensKv?.get !== "function"
  ) {
    return Object.freeze({
      status: "unconfigured",
      checked: false,
      rewards: Object.freeze([]),
      tokenStored: false,
      error: null
    });
  }

  let accessToken: string;
  let observedAt = Date.now();
  try {
    accessToken = await getBroadcasterRedemptionsAccessToken(env, {
      request,
      expectedBroadcasterId: broadcasterId
    });
  } catch (error) {
    if (error instanceof BroadcasterRedemptionsTokenError) {
      if (error.reason === "temporary_error") {
        return Object.freeze({
          status: "error",
          checked: false,
          rewards: Object.freeze([]),
          tokenStored: true,
          error: "Couldn't load Channel Points rewards from Twitch right now."
        });
      }
      return Object.freeze({
        status: "needs_auth",
        checked: false,
        rewards: Object.freeze([]),
        tokenStored: false,
        error: error.reason === "missing_token" ? null : error.message
      });
    }
    return Object.freeze({
      status: "error",
      checked: false,
      rewards: Object.freeze([]),
      tokenStored: false,
      error: "Couldn't load Channel Points rewards from Twitch right now."
    });
  }

  try {
    let usedAccessToken = accessToken;
    let outcome = await fetchCustomRewardsOnce(clientId, usedAccessToken, broadcasterId, request);

    // If Twitch returned 401 (e.g. token invalidated before stored expires_at),
    // try refreshing once before asking the broadcaster to re-authorize.
    if (outcome.kind === "unauthorized") {
      try {
        observedAt = Date.now();
        const refreshed = await getBroadcasterRedemptionsAccessToken(env, {
          request,
          forceRefresh: true,
          expectedBroadcasterId: broadcasterId,
          failedAccessToken: usedAccessToken
        });
        usedAccessToken = refreshed;
        outcome = await fetchCustomRewardsOnce(clientId, usedAccessToken, broadcasterId, request);
      } catch (refreshError) {
        if (refreshError instanceof BroadcasterRedemptionsTokenError) {
          if (refreshError.reason === "temporary_error") {
            return Object.freeze({
              status: "error",
              checked: false,
              rewards: Object.freeze([]),
              tokenStored: true,
              error: "Couldn't load Channel Points rewards from Twitch right now."
            });
          }
          return Object.freeze({
            status: "needs_auth",
            checked: false,
            rewards: Object.freeze([]),
            tokenStored: false,
            error: "Streamer authorization expired or was revoked. Re-authorize the Streamer account to load your channel rewards."
          });
        }
        return Object.freeze({
          status: "error",
          checked: false,
          rewards: Object.freeze([]),
          tokenStored: true,
          error: "Couldn't load Channel Points rewards from Twitch right now."
        });
      }
    }

    if (outcome.kind === "ok") {
      return Object.freeze({
        status: "ok",
        checked: true,
        rewards: outcome.rewards,
        tokenStored: true,
        error: null
      });
    }

    if (outcome.kind === "not_affiliate") {
      return Object.freeze({
        status: "not_affiliate",
        checked: true,
        rewards: Object.freeze([]),
        tokenStored: true,
        error: "Channel Points are only available on Twitch Affiliate and Partner channels."
      });
    }

    if (outcome.kind === "unauthorized" || outcome.kind === "forbidden") {
      const revokeResult = await revokeStoredOAuthTokenIfCurrent(
        env,
        "broadcasterRedemptions",
        outcome.kind === "unauthorized" ? "authorization_revoked" : "missing_scope",
        {
          expectedToken: { access_token: usedAccessToken },
          observedAt
        }
      );
      if (!revokeResult.revoked && revokeResult.reason !== "missing_token") {
        return Object.freeze({
          status: "error",
          checked: false,
          rewards: Object.freeze([]),
          tokenStored: true,
          error: "Couldn't load Channel Points rewards from Twitch right now."
        });
      }
      return Object.freeze({
        status: "needs_auth",
        checked: false,
        rewards: Object.freeze([]),
        tokenStored: false,
        error: "Streamer authorization is missing or revoked. Re-authorize the Streamer account with channel:read:redemptions."
      });
    }

    return Object.freeze({
      status: "error",
      checked: false,
      rewards: Object.freeze([]),
      tokenStored: true,
      error: `Couldn't load Channel Points rewards from Twitch right now (HTTP ${outcome.status}).`
    });
  } catch {
    return Object.freeze({
      status: "error",
      checked: false,
      rewards: Object.freeze([]),
      tokenStored: true,
      error: "Couldn't load Channel Points rewards from Twitch right now."
    });
  }
}
