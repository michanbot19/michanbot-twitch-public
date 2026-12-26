import type { DeliveryModule, DeliveryRequest, DeliveryResult } from "./contracts.ts";
import { requireConfiguredString } from "../config/validation.ts";
import { selectRequired } from "./registry.ts";
import { deliverReply } from "../delivery.ts";
import type { TwitchEnvironment } from "../types.ts";

export type DeliveryHandler = (env: TwitchEnvironment, request: DeliveryRequest) => Promise<DeliveryResult>;

/** Required and statically allowlisted, matching Brain's module factory pattern. */
export function createDeliveryModule(
  env: TwitchEnvironment,
  handler: DeliveryHandler = (environment, request) =>
    deliverReply(environment, request)
): DeliveryModule {
  return selectRequired<DeliveryModule>(
    "delivery",
    requireConfiguredString(env.MODULE_DELIVERY, "MODULE_DELIVERY"),
    {
      "twitch-api": {
        deliver: request => handler(env, request)
      }
    }
  );
}
