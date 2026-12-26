import type { DeliveryRequest } from "../modules/contracts.ts";
import type { TwitchIdentity } from "../config/identity.ts";
import { deliveryLog } from "./log.ts";

/** Preserve validation order and exact invalid-request diagnostics. */
export function validateDeliveryRequest(input: DeliveryRequest, identity: TwitchIdentity): void {
  if (
    !input ||
    input.platform !== "twitch" ||
    input.channelId !== identity.broadcasterId ||
    typeof input.messageId !== "string" ||
    !input.messageId.trim() ||
    typeof input.username !== "string" ||
    !/^[a-z0-9_]{1,25}$/i.test(input.username) ||
    typeof input.text !== "string" ||
    !input.text.trim()
  ) {
    deliveryLog("delivery_rejected", {
      messageId: input?.messageId,
      reason: "invalid_request"
    }, true);

    throw new Error(
      "Invalid Twitch delivery request"
    );
  }
}
