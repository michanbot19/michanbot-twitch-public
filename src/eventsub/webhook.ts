import { requireConfiguredString } from "../config/validation.ts";
import type { TwitchEnvironment } from "../types.ts";
import { getTwitchIdentity } from "../config/identity.ts";
import { textResponse } from "../utils.ts";
import { verifyTwitchSignature } from "./signature.ts";
import { enqueueTwitchMessage } from "./queue.ts";
import {
  resolveEventSubTrigger,
  type EventSubSubscription
} from "../triggers.ts";

interface EventSubBody {
  challenge?: string;
  subscription?: EventSubSubscription;
  event?: unknown;
}

export async function handleTwitchWebhook(
  request: Request,
  env: TwitchEnvironment
): Promise<Response> {
  if (request.method === "GET") {
    return textResponse(
      "Twitch EventSub endpoint ready."
    );
  }

  if (request.method !== "POST") {
    return textResponse("Method not allowed", 405);
  }

  const eventSubSecret = requireConfiguredString(env.TWITCH_EVENTSUB_SECRET, "TWITCH_EVENTSUB_SECRET");
  const rawBody = await request.text();

  const valid = await verifyTwitchSignature(
    request,
    rawBody,
    eventSubSecret
  );

  if (!valid) {
    return textResponse(
      "Invalid Twitch signature",
      403
    );
  }

  let body: EventSubBody;

  try {
    body = JSON.parse(rawBody) as EventSubBody;
  } catch {
    return textResponse(
      "Invalid EventSub JSON",
      400
    );
  }

  const type = request.headers.get(
    "Twitch-Eventsub-Message-Type"
  );

  if (type === "webhook_callback_verification") {
    return textResponse(body.challenge || "");
  }

  if (type === "revocation") {
    console.warn("Twitch EventSub revoked", {
      type: body.subscription?.type,
      status: body.subscription?.status
    });

    return textResponse("OK");
  }

  if (type !== "notification") {
    return textResponse("OK");
  }

  const identity = getTwitchIdentity(env);
  const resolved = await resolveEventSubTrigger(
    body.subscription,
    body.event,
    env,
    identity
  );

  if (!resolved) {
    return textResponse("OK");
  }

  return enqueueTwitchMessage(env, resolved.message, resolved);
}
