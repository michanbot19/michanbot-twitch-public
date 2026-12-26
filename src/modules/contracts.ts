/**
 * Shared compile-time contracts for the Twitch adapter's module architecture.
 * Brain owns chat memory and Gemini generation; Twitch owns EventSub,
 * OAuth, delivery, and the independent break-reminder scheduler.
 */
import type { TwitchEnvironment } from "../types.ts";

export interface TwitchMessage {
  readonly platform: "twitch";
  readonly channelId: string;
  readonly messageId: string;
  readonly userId: string;
  readonly username: string;
  readonly text: string;
}

export interface DeliveryRequest {
  readonly platform: "twitch";
  readonly channelId: string;
  readonly messageId: string;
  readonly username: string;
  readonly text: string;
}

export interface DeliveryResult {
  readonly delivered: boolean;
  readonly duplicate: boolean;
  readonly twitchMessageId?: string | null;
}

export interface DeliveryModule {
  deliver(input: DeliveryRequest): Promise<DeliveryResult>;
}

export interface ReminderModule {
  check(): Promise<void>;
}

import type { TwitchRedemptionRule } from "../redemptions.ts";

export interface EmotesModule {
  loadInstructions(): Promise<string>;
  resolveForMessage(texts: ReadonlyArray<string | null | undefined>): Promise<string | null>;
  matchForMessage?(texts: ReadonlyArray<string | null | undefined>): Promise<Readonly<Record<string, string>>>;
}

export interface RedemptionsModule {
  matchReward(reward: { id?: string | null; title?: string | null }): Promise<TwitchRedemptionRule | null>;
}

/** Optional modules are enabled independently of required delivery. */
export interface TwitchModuleSet {
  readonly delivery: DeliveryModule;
  readonly reminders: ReminderModule | null;
  readonly emotes?: EmotesModule | null;
  readonly redemptions?: RedemptionsModule | null;
}

export type ModuleSelection<T extends string> = T | "disabled";

/**
 * Non-invasive module-selection view, used only by configuration status.
 * Runtime factories take the full TwitchEnvironment so production handlers
 * cannot be compiled against an environment missing KV, D1 or Brain.
 */
export type TwitchModuleEnv =
  Pick<TwitchEnvironment, "MODULE_DELIVERY" | "MODULE_REMINDERS" | "MODULE_EMOTES" | "MODULE_REDEMPTIONS">;
