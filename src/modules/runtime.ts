import type {
  DeliveryRequest, DeliveryResult, TwitchModuleSet
} from "./contracts.ts";
import type { TwitchEnvironment } from "../types.ts";
import { createDeliveryModule } from "./delivery.ts";
import { createReminderModule } from "./reminders.ts";
import { createEmotesModule } from "./emotes.ts";
import { createRedemptionsModule } from "./redemptions.ts";
import type { TwitchRedemptionRules } from "../redemptions.ts";

export type { TwitchModuleEnv } from "./contracts.ts";

/** Injection hooks retain the existing test and integration contract. */
export interface TwitchHandlers {
  deliver(env: TwitchEnvironment, request: DeliveryRequest): Promise<DeliveryResult>;
  checkReminder(env: TwitchEnvironment): Promise<unknown>;
  loadEmotes?(env: Pick<TwitchEnvironment, "TWITCH_CONFIG">): Promise<string>;
  loadRedemptions?(env: Pick<TwitchEnvironment, "TWITCH_CONFIG">): Promise<TwitchRedemptionRules>;
}

/**
 * Compose independent, allowlisted Twitch feature modules.
 * Matches Brain's per-feature factories without changing existing consumers.
 */
export function createTwitchModules(
  env: TwitchEnvironment,
  handlers?: TwitchHandlers
): TwitchModuleSet {
  return {
    delivery: createDeliveryModule(env, handlers?.deliver),
    reminders: createReminderModule(env, handlers?.checkReminder),
    emotes: createEmotesModule(env, handlers?.loadEmotes),
    redemptions: createRedemptionsModule(env, handlers?.loadRedemptions)
  };
}
