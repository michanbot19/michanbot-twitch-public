import type { TwitchIdentity } from "../config/identity.ts";
import type { TwitchEnvironment } from "../types.ts";

/** KV key in TWITCH_CONFIG storing per-feature runtime enable/disable flags. */
export const TWITCH_FEATURES_KEY = "features";

export type TwitchFeatureId =
  | "core"
  | "mentions"
  | "emotes"
  | "redemptions"
  | "follows"
  | "reminders";

export interface TwitchFeatureFlag {
  readonly enabled: boolean;
}

export type TwitchFeatureFlags = Readonly<Record<string, TwitchFeatureFlag>>;

export interface TwitchFeaturePermission {
  readonly targetAccount: "broadcaster" | "bot";
  readonly scope: string;
  readonly label: string;
  readonly authorizePath: string;
  /** Optional extra requirement shown in the permission dialog (e.g. moderator status). */
  readonly note?: string;
}

export interface TwitchFeatureSpec {
  readonly id: TwitchFeatureId;
  readonly label: string;
  readonly description: string;
  /** Locked features cannot be switched off manually. */
  readonly locked: boolean;
  /** EventSub subscription metadata; omitted for non-EventSub features. */
  readonly eventSubType?: string;
  readonly eventSubVersion?: string;
  readonly permissions: readonly TwitchFeaturePermission[];
  /**
   * Runtime state when no KV flag has been saved yet. Defaults to true for
   * backwards compatibility; new opt-in features set this to false.
   */
  readonly enabledByDefault?: boolean;
  /**
   * When true, switching the feature OFF also deletes its EventSub
   * subscription on Twitch, so no events reach the Worker at all (the KV flag
   * alone can take ~60s to propagate because KV reads are edge-cached).
   */
  readonly unsubscribeOnDisable?: boolean;
  buildCondition?(identity: TwitchIdentity): Record<string, string>;
}

/**
 * Canonical registry of individually managed Twitch features.
 * Future features (e.g. raids) register here so the sidebar,
 * master switch, permission dialog, and setup all stay uniform.
 */
export const TWITCH_FEATURES: readonly TwitchFeatureSpec[] = Object.freeze([
  Object.freeze({
    id: "core",
    label: "Core",
    description: "Master kill switch for all Twitch features, Streamer & Bot accounts, and platform instructions.",
    locked: false,
    enabledByDefault: true,
    permissions: Object.freeze([
      Object.freeze({
        targetAccount: "broadcaster",
        scope: "channel:bot",
        label: "Allow bot in channel chat",
        authorizePath: "/oauth/broadcaster/start?feature=core&return_to=%2Fadmin%3Foauth%3Dok%26feature%3Dcore%23core"
      }),
      Object.freeze({
        targetAccount: "bot",
        scope: "user:read:chat user:write:chat user:bot",
        label: "Connect bot chat account",
        authorizePath: "/oauth/start?return_to=%2Fadmin%3Foauth%3Dok%26feature%3Dcore%23core"
      })
    ])
  }),
  Object.freeze({
    id: "mentions",
    label: "Mention Replies",
    description: "Reply in Twitch chat when viewers @mention your bot or reply directly to its messages.",
    locked: false,
    enabledByDefault: true,
    eventSubType: "channel.chat.message",
    eventSubVersion: "1",
    permissions: Object.freeze([
      Object.freeze({
        targetAccount: "broadcaster",
        scope: "channel:bot",
        label: "Allow bot in channel chat",
        authorizePath: "/oauth/broadcaster/start?feature=mentions&return_to=%2Fadmin%3Foauth%3Dok%26feature%3Dmentions%23mentions"
      }),
      Object.freeze({
        targetAccount: "bot",
        scope: "user:read:chat user:write:chat user:bot",
        label: "Connect bot chat account",
        authorizePath: "/oauth/start?return_to=%2Fadmin%3Foauth%3Dok%26feature%3Dmentions%23mentions"
      })
    ]),
    buildCondition(identity: TwitchIdentity) {
      return {
        broadcaster_user_id: identity.broadcasterId,
        user_id: identity.botId
      };
    }
  }),
  Object.freeze({
    id: "emotes",
    label: "Emotes",
    description: "Understand custom channel emotes and let the bot use Twitch-verified emotes in replies.",
    locked: false,
    enabledByDefault: true,
    permissions: Object.freeze([
      Object.freeze({
        targetAccount: "bot",
        scope: "user:read:emotes",
        label: "Verify emotes the bot can send",
        authorizePath: "/oauth/start?feature=emotes&return_to=%2Fadmin%23emotes"
      })
    ])
  }),
  Object.freeze({
    id: "reminders",
    label: "Break Reminder",
    description: "Post gentle, periodic break reminders in chat while your stream is live.",
    locked: false,
    enabledByDefault: true,
    permissions: Object.freeze([])
  }),
  Object.freeze({
    id: "redemptions",
    label: "Point Redemption",
    description: "Reply to Channel Points custom reward redemptions.",
    locked: false,
    eventSubType: "channel.channel_points_custom_reward_redemption.add",
    eventSubVersion: "1",
    permissions: Object.freeze([
      Object.freeze({
        targetAccount: "broadcaster",
        scope: "channel:read:redemptions",
        label: "Read Channel Points redemptions",
        authorizePath: "/oauth/broadcaster/start?feature=redemptions&return_to=%2Fadmin%3Foauth%3Dok%26feature%3Dredemptions%23redemptions"
      })
    ]),
    buildCondition(identity: TwitchIdentity) {
      return {
        broadcaster_user_id: identity.broadcasterId
      };
    }
  }),
  Object.freeze({
    id: "follows",
    label: "Follower Greeting",
    description: "Greet viewers in chat when they follow the channel.",
    locked: false,
    eventSubType: "channel.follow",
    eventSubVersion: "2",
    enabledByDefault: false,
    unsubscribeOnDisable: true,
    permissions: Object.freeze([
      Object.freeze({
        targetAccount: "bot",
        scope: "moderator:read:followers",
        label: "Read channel followers as moderator",
        authorizePath: "/oauth/start?feature=follows&return_to=%2Fadmin%3Foauth%3Dok%26feature%3Dfollows%23follows",
        note: "The bot account must be a moderator in your channel. Type /mod <bot_name> in your Twitch chat first."
      })
    ]),
    buildCondition(identity: TwitchIdentity) {
      // Twitch requires a moderator (or the broadcaster) who granted
      // moderator:read:followers; the bot acts as that moderator.
      return {
        broadcaster_user_id: identity.broadcasterId,
        moderator_user_id: identity.botId
      };
    }
  })
]);

export function getFeatureSpec(id: string): TwitchFeatureSpec | null {
  return TWITCH_FEATURES.find(feature => feature.id === id) || null;
}

/**
 * Load per-feature runtime flags from TWITCH_CONFIG["features"].
 * Missing or malformed values fail safe to an empty map so defaults apply.
 */
export async function loadTwitchFeatureFlags(
  env: Pick<TwitchEnvironment, "TWITCH_CONFIG">
): Promise<TwitchFeatureFlags> {
  if (typeof env.TWITCH_CONFIG?.get !== "function") {
    return Object.freeze({});
  }
  const raw = await env.TWITCH_CONFIG.get(TWITCH_FEATURES_KEY);
  if (typeof raw !== "string" || !raw.trim()) {
    return Object.freeze({});
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return Object.freeze({});
    }
    const flags: Record<string, TwitchFeatureFlag> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (value && typeof value === "object" && typeof (value as { enabled?: unknown }).enabled === "boolean") {
        flags[key] = Object.freeze({ enabled: (value as { enabled: boolean }).enabled });
      }
    }
    return Object.freeze(flags);
  } catch {
    return Object.freeze({});
  }
}

/**
 * Save a single feature's runtime enabled state to TWITCH_CONFIG["features"].
 */
export async function saveTwitchFeatureFlag(
  env: Pick<TwitchEnvironment, "TWITCH_CONFIG">,
  featureId: TwitchFeatureId,
  enabled: boolean
): Promise<TwitchFeatureFlags> {
  if (typeof env.TWITCH_CONFIG?.put !== "function") {
    throw new Error("TWITCH_CONFIG KV binding with put() is required to save feature settings.");
  }
  const current = await loadTwitchFeatureFlags(env);
  const next: Record<string, TwitchFeatureFlag> = {
    ...current,
    [featureId]: Object.freeze({ enabled })
  };
  await env.TWITCH_CONFIG.put(TWITCH_FEATURES_KEY, JSON.stringify(next, null, 2));
  return Object.freeze(next);
}

/**
 * Check whether a feature is effectively enabled in KV.
 * Core acts as the master kill switch: when Core is disabled, every feature
 * resolves to false while preserving individual feature flags for resume.
 */
export async function isTwitchFeatureEnabled(
  env: Pick<TwitchEnvironment, "TWITCH_CONFIG">,
  featureId: TwitchFeatureId
): Promise<boolean> {
  const flags = await loadTwitchFeatureFlags(env);
  if (!resolveFeatureEnabledFlag("core", flags.core)) {
    return false;
  }
  if (featureId === "core") {
    return true;
  }
  return resolveFeatureEnabledFlag(featureId, flags[featureId]);
}

/** Resolve a feature's own runtime flag (before Core master-switch gating), applying the spec default when unset. */
export function resolveFeatureEnabledFlag(
  featureId: TwitchFeatureId,
  entry: TwitchFeatureFlag | undefined
): boolean {
  if (entry) return entry.enabled;
  return getFeatureSpec(featureId)?.enabledByDefault ?? true;
}
