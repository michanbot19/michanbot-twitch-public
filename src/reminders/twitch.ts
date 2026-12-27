import type { TwitchEnvironment } from "../types.ts";
import { getTwitchIdentity } from "../config/identity.ts";
import { getTwitchHelixHeaders, postTwitchChatMessage } from "../twitch/helix.ts";
import { prepareOutgoingEmoteText } from "../emotes/usage.ts";
import type { TwitchChatSendResponse } from "../twitch/helix.ts";
import { SETTINGS, log } from "./shared.ts";
import type { StreamStatus, ReminderDelivery } from "./shared.ts";

interface TwitchStreamsResponse {
  data?: Array<{ user_id?: string; type?: string; id?: string; started_at?: string }>;
}
export async function getStreamStatus(
  env: TwitchEnvironment,
  request: typeof fetch = fetch
): Promise<StreamStatus> {
  const identity = getTwitchIdentity(env);
  const headers = await getTwitchHelixHeaders(env, "Twitch bot access token unavailable.");

  const url = new URL(
    "https://api.twitch.tv/helix/streams"
  );

  url.searchParams.set(
    "user_id",
    identity.broadcasterId
  );

  const response = await request(url.toString(), {
    headers,
    signal: AbortSignal.timeout(
      SETTINGS.timeoutMs
    )
  });

  if (!response.ok) {
    log("stream_status_error", {
      status: response.status
    }, true);

    throw new Error(
      `Twitch stream lookup HTTP ${response.status}`
    );
  }

  const data = await response.json() as TwitchStreamsResponse;

  const stream = (data.data || []).find(
    item =>
      String(item.user_id) ===
      identity.broadcasterId &&
      item.type === "live"
  );

  if (!stream) {
    return {
      online: false,
      streamId: null,
      startedAt: null
    };
  }

  return {
    online: true,
    streamId: String(stream.id),
    startedAt: String(stream.started_at)
  };
}

export async function sendReminder(env: TwitchEnvironment, text: string): Promise<ReminderDelivery> {
  const headers = await getTwitchHelixHeaders(env, "Twitch bot access token unavailable.");
  const formattedText = await prepareOutgoingEmoteText(env, text);

  const response = await postTwitchChatMessage(
    headers,
    formattedText,
    SETTINGS.timeoutMs,
    getTwitchIdentity(env)
  );

  let data;

  try {
    data = await response.json() as TwitchChatSendResponse;
  } catch {
    throw new Error(
      "Invalid Twitch send response."
    );
  }

  const result = data?.data?.[0];
  const isSent = result?.is_sent === true;

  log("twitch_send_result", {
    status: response.status,
    isSent,
    dropReason:
      result?.drop_reason?.code || null
  }, !response.ok || !isSent);

  if (!response.ok || !isSent) {
    throw new Error(
      "Twitch rejected the reminder."
    );
  }

  return {
    delivered: true,
    twitchMessageId:
      result.message_id || null
  };
}

export async function deliverIfLive(
  env: TwitchEnvironment,
  originalStream: StreamStatus,
  text: string,
  target: number | null = null
): Promise<ReminderDelivery> {
  const latest = await getStreamStatus(env);

  if (!latest.online) {
    return {
      delivered: false,
      reason: "offline"
    };
  }

  if (
    latest.streamId !== originalStream.streamId ||
    latest.startedAt !== originalStream.startedAt
  ) {
    return {
      delivered: false,
      reason: "stream_restarted"
    };
  }

  if (target !== null) {
    const lateness = Date.now() - target;

    if (
      lateness < 0 ||
      lateness > SETTINGS.graceMs
    ) {
      return {
        delivered: false,
        reason: "too_late"
      };
    }
  }

  return sendReminder(env, text);
}
