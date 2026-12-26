import type { RedemptionsModule } from "./contracts.ts";
import { selectOptional } from "./registry.ts";
import {
  loadTwitchRedemptions,
  matchRedemptionRule,
  type TwitchRedemptionRules
} from "../redemptions.ts";
import { isTwitchFeatureEnabled } from "../admin/features.ts";
import type { TwitchEnvironment } from "../types.ts";

export type RedemptionsHandler = (
  env: Pick<TwitchEnvironment, "TWITCH_CONFIG">
) => Promise<TwitchRedemptionRules>;

const defaultRedemptionsHandler: RedemptionsHandler = async environment =>
  loadTwitchRedemptions(environment);

/**
 * Optional Channel Points redemptions module; can be set to "kv", "disabled",
 * or omitted (defaults to "kv" so existing deployments work without extra vars).
 */
export function createRedemptionsModule(
  env: Pick<TwitchEnvironment, "TWITCH_CONFIG" | "MODULE_REDEMPTIONS">,
  handler: RedemptionsHandler = defaultRedemptionsHandler
): RedemptionsModule | null {
  const rawSelection = typeof env.MODULE_REDEMPTIONS === "string"
    ? env.MODULE_REDEMPTIONS.trim()
    : "";
  const selection = rawSelection ? rawSelection : "kv";

  return selectOptional<RedemptionsModule>(
    "redemptions",
    selection,
    {
      kv: {
        async matchReward(reward) {
          if (typeof env.TWITCH_CONFIG?.get !== "function" && handler === defaultRedemptionsHandler) {
            return null;
          }
          if (typeof env.TWITCH_CONFIG?.get === "function") {
            const enabled = await isTwitchFeatureEnabled(env, "redemptions");
            if (!enabled) {
              return null;
            }
          }
          const rules = await handler(env);
          return matchRedemptionRule(rules, reward);
        }
      }
    }
  );
}
