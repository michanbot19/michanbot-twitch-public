import type { TwitchEnvironment } from "../types.ts";
import type { DeliveryRequest } from "../modules/contracts.ts";
import { deliveryLog } from "./log.ts";
import { getTwitchHelixHeaders, postTwitchChatMessage } from "../twitch/helix.ts";
import { getTwitchIdentity } from "../config/identity.ts";
import type { TwitchChatSendResponse } from "../twitch/helix.ts";

export type TwitchSendResponse = TwitchChatSendResponse;

/** Twitch Helix transport. Does not read/write deduplication markers. */
export async function sendTwitchChatMessage(
  env: TwitchEnvironment,
  input: DeliveryRequest
): Promise<TwitchSendResponse> {
  const headers = await getTwitchHelixHeaders(
    env,
    "Twitch bot access token unavailable"
  );

  const messageText =
    `@${input.username} ${input.text}`.trim();

  const startedAt = Date.now();

  let response;

  try {
    response = await postTwitchChatMessage(
      headers,
      messageText,
      15000,
      getTwitchIdentity(env)
    );
  } catch (error) {
    deliveryLog("twitch_network_error", {
      messageId: input.messageId,
      reason: error instanceof Error ? error.name : "network_error",
      durationMs: Date.now() - startedAt
    }, true);

    throw error;
  }

  let data: TwitchSendResponse;

  try {
    data = await response.json() as TwitchSendResponse;
  } catch {
    deliveryLog("twitch_invalid_response", {
      messageId: input.messageId,
      status: response.status
    }, true);

    throw new Error(
      "Twitch returned invalid JSON"
    );
  }

  const result = data?.data?.[0];

  const isSent = result?.is_sent === true;

  const dropReason =
    result?.drop_reason?.code ||
    result?.drop_reason?.message ||
    null;

  deliveryLog("twitch_api_response", {
    messageId: input.messageId,
    status: response.status,
    success: response.ok,
    isSent,
    reason: dropReason,
    durationMs: Date.now() - startedAt
  }, !response.ok || !isSent);

  if (!response.ok || !isSent) {
    const error = Object.assign(
      new Error(
        `Twitch chat delivery failed: HTTP ${response.status}` +
        (dropReason ? ` (${dropReason})` : "")
      ),
      { status: response.status }
    );

    throw error;
  }

  return data;
}
