import { requireConfiguredString } from "../config/validation.ts";
import type { TwitchIdentity } from "../config/identity.ts";
import { getBotAccessToken } from "../oauth.ts";
import type { TwitchEnvironment } from "../types.ts";

/** Shared Helix authentication and payload shape, not a generic HTTP abstraction. */
export type TwitchHelixHeaders = {
  Authorization: string;
  "Client-Id": string;
};

export interface TwitchChatSendResponse {
  data?: Array<{
    is_sent?: boolean;
    message_id?: string;
    drop_reason?: {
      code?: string;
      message?: string;
    };
  }>;
}

/**
 * Authorize Helix calls using the existing bot OAuth KV cache.
 * Callers retain their own error wording, logs and send policy.
 */
export async function getTwitchHelixHeaders(
  env: TwitchEnvironment,
  missingTokenError: string,
  request: typeof fetch = fetch
): Promise<TwitchHelixHeaders> {
  requireConfiguredString(env.TWITCH_CLIENT_ID, "TWITCH_CLIENT_ID");
  const accessToken = await getBotAccessToken(env, request);
  if (typeof accessToken !== "string" || !accessToken.trim()) {
    throw new Error(missingTokenError);
  }

  return {
    Authorization: `Bearer ${accessToken}`,
    "Client-Id": env.TWITCH_CLIENT_ID
  };
}

/**
 * Shared Send Chat Message request. Twitch reply and break-reminder
 * services still interpret the response independently.
 */
export function postTwitchChatMessage(
  headers: TwitchHelixHeaders,
  message: string,
  timeoutMs: number,
  identity: TwitchIdentity
): Promise<Response> {
  return fetch("https://api.twitch.tv/helix/chat/messages", {
    method: "POST",
    headers: {
      ...headers,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      broadcaster_id: identity.broadcasterId,
      sender_id: identity.botId,
      message
    }),
    signal: AbortSignal.timeout(timeoutMs)
  });
}

/**
 * Shared Get Channel Information request (GET /helix/channels?broadcaster_id=...).
 * Callers extract only the minimal public fields they need (such as broadcaster_language).
 */
export function getTwitchChannelInformation(
  headers: TwitchHelixHeaders,
  broadcasterId: string,
  timeoutMs: number,
  fetcher: typeof fetch = fetch
): Promise<Response> {
  const url = new URL("https://api.twitch.tv/helix/channels");
  url.searchParams.set("broadcaster_id", broadcasterId);

  return fetcher(url.toString(), {
    method: "GET",
    headers,
    signal: AbortSignal.timeout(timeoutMs)
  });
}
