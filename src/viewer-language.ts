import type { TwitchEnvironment } from "./types.ts";
import {
  getTwitchHelixHeaders,
  getTwitchChannelInformation
} from "./twitch/helix.ts";

/**
 * Cold-start public broadcast language lookup via Twitch Helix
 * GET /helix/channels?broadcaster_id={viewer_user_id}.
 *
 * Privacy contract:
 * - Invoked only on demand by michanbot-brain when current-message and
 *   established conversation language are both unavailable.
 * - Extracts ONLY `broadcaster_language` and discards all other channel fields.
 * - Never fetches biographies, followed channels, location, or lurker data.
 * - Never logs OAuth tokens, viewer IDs, or raw API bodies.
 */

const LOOKUP_TIMEOUT_MS = 5000;
const TWITCH_USER_ID_PATTERN = /^\d{1,32}$/;
const SAFE_LANGUAGE_CODE_PATTERN = /^[a-z]{2,8}(?:-[a-z0-9]{2,8})?$/i;

export interface ViewerBroadcastLanguageRequest {
  readonly userId: string;
}

export type ViewerBroadcastLanguageReason =
  | "ok"
  | "empty"
  | "channel_not_found"
  | "invalid_user_id"
  | "token_unavailable"
  | "rate_limited"
  | "unauthorized"
  | "bad_request"
  | "http_error"
  | "timeout"
  | "network_error"
  | "invalid_json";

export interface ViewerBroadcastLanguageResult {
  readonly ok: boolean;
  readonly broadcasterLanguage: string | null;
  readonly status: number;
  readonly reason: ViewerBroadcastLanguageReason;
}

interface TwitchChannelLanguageResponse {
  data?: Array<{
    broadcaster_language?: unknown;
  }>;
}

function logLookupWarning(
  logger: Pick<Console, "warn">,
  reason: ViewerBroadcastLanguageReason,
  status: number,
  durationMs: number
): void {
  logger.warn(JSON.stringify({
    component: "michanbot-twitch",
    event: "viewer_broadcast_language_unavailable",
    reason,
    status,
    durationMs
  }));
}

export async function lookupViewerBroadcastLanguage(
  env: TwitchEnvironment,
  input: ViewerBroadcastLanguageRequest,
  fetcher: typeof fetch = fetch,
  logger: Pick<Console, "warn"> = console
): Promise<ViewerBroadcastLanguageResult> {
  const userId = typeof input?.userId === "string" ? input.userId.trim() : "";
  if (!TWITCH_USER_ID_PATTERN.test(userId)) {
    return {
      ok: false,
      broadcasterLanguage: null,
      status: 0,
      reason: "invalid_user_id"
    };
  }

  const startedAt = Date.now();
  let headers;
  try {
    headers = await getTwitchHelixHeaders(
      env,
      "Twitch bot access token unavailable"
    );
  } catch {
    logLookupWarning(logger, "token_unavailable", 0, Date.now() - startedAt);
    return {
      ok: false,
      broadcasterLanguage: null,
      status: 0,
      reason: "token_unavailable"
    };
  }

  let response: Response;
  try {
    response = await getTwitchChannelInformation(
      headers,
      userId,
      LOOKUP_TIMEOUT_MS,
      fetcher
    );
  } catch (error) {
    const isTimeout = error instanceof Error && (
      error.name === "TimeoutError" || error.name === "AbortError"
    );
    const reason: ViewerBroadcastLanguageReason = isTimeout ? "timeout" : "network_error";
    logLookupWarning(logger, reason, 0, Date.now() - startedAt);
    return {
      ok: false,
      broadcasterLanguage: null,
      status: 0,
      reason
    };
  }

  if (!response.ok) {
    const reason: ViewerBroadcastLanguageReason =
      response.status === 429
        ? "rate_limited"
        : response.status === 401
          ? "unauthorized"
          : response.status === 400
            ? "bad_request"
            : "http_error";
    logLookupWarning(logger, reason, response.status, Date.now() - startedAt);
    return {
      ok: false,
      broadcasterLanguage: null,
      status: response.status,
      reason
    };
  }

  let payload: TwitchChannelLanguageResponse;
  try {
    payload = await response.json() as TwitchChannelLanguageResponse;
  } catch {
    logLookupWarning(logger, "invalid_json", response.status, Date.now() - startedAt);
    return {
      ok: false,
      broadcasterLanguage: null,
      status: response.status,
      reason: "invalid_json"
    };
  }

  const entry = Array.isArray(payload?.data) ? payload.data[0] : undefined;
  if (!entry || typeof entry !== "object") {
    return {
      ok: true,
      broadcasterLanguage: null,
      status: response.status,
      reason: "channel_not_found"
    };
  }

  // Extract ONLY broadcaster_language; discard title, game, tags, logins, etc.
  const rawLanguage = typeof entry.broadcaster_language === "string"
    ? entry.broadcaster_language.trim().toLowerCase()
    : "";

  if (!rawLanguage || !SAFE_LANGUAGE_CODE_PATTERN.test(rawLanguage)) {
    return {
      ok: true,
      broadcasterLanguage: null,
      status: response.status,
      reason: "empty"
    };
  }

  return {
    ok: true,
    broadcasterLanguage: rawLanguage,
    status: response.status,
    reason: "ok"
  };
}
