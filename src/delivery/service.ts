import type { TwitchEnvironment } from "../types.ts";
import type { DeliveryRequest, DeliveryResult } from "../modules/contracts.ts";
import { validateDeliveryRequest } from "./validate.ts";
import { getTwitchIdentity } from "../config/identity.ts";
import { assertDeliveryTokenStore, isDeliveryDuplicate, markDeliverySent } from "./dedup.ts";
import { sendTwitchChatMessage } from "./twitch.ts";
import { deliveryLog } from "./log.ts";
import { prepareOutgoingEmoteText } from "../emotes/usage.ts";
import { isTwitchFeatureEnabled } from "../admin/features.ts";

/** Brain-to-Twitch RPC orchestration; validation → dedup → send → confirm in D1. */
export async function deliverReply(env: TwitchEnvironment, input: DeliveryRequest): Promise<DeliveryResult> {
  validateDeliveryRequest(input, getTwitchIdentity(env));
  assertDeliveryTokenStore(env);

  const messageId = input.messageId;

  deliveryLog("delivery_received", { messageId });

  if (await isDeliveryDuplicate(env, input)) {
    deliveryLog("delivery_duplicate_skipped", {
      messageId,
      reason: "already_sent"
    });

    return { delivered: true, duplicate: true };
  }

  let coreEnabled = true;
  try {
    coreEnabled = await isTwitchFeatureEnabled(env, "core");
  } catch {
    // Do not block delivery on transient KV read failures.
  }
  if (!coreEnabled) {
    deliveryLog("delivery_skipped_core_disabled", { messageId });
    return { delivered: true, duplicate: false, twitchMessageId: null };
  }

  // Emote replies: drop emotes the bot cannot send and space usable ones so
  // Twitch renders them. Returns the text unchanged when the flag is off.
  const text = await prepareOutgoingEmoteText(env, input.text);
  const result = await sendTwitchChatMessage(env, text === input.text ? input : { ...input, text });

  // Twitch already confirmed is_sent. A failed D1 marker write must not
  // turn a completed send into a retryable RPC failure, which could cause
  // Brain to send the same message again. Log the degraded deduplication.
  let markerRecorded = true;
  try {
    await markDeliverySent(env, input);
  } catch (error) {
    markerRecorded = false;
    deliveryLog("delivery_marker_write_failed", {
      messageId,
      reason: error instanceof Error ? error.name : "unknown_error"
    }, true);
  }

  deliveryLog("delivery_confirmed", {
    messageId,
    success: true,
    markerRecorded
  });

  return {
    delivered: true,
    duplicate: false,
    twitchMessageId: result?.data?.[0]?.message_id || null
  };
}
