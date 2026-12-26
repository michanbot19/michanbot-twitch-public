import type { EmotesModule } from "./contracts.ts";
import { requireConfiguredString } from "../config/validation.ts";
import { selectOptional } from "./registry.ts";
import {
  formatEmoteGlossaryInstructions,
  formatSupplementaryEmoteContext,
  loadTwitchEmotes,
  matchEmotesInMessage
} from "../emotes.ts";
import { isTwitchFeatureEnabled } from "../admin/features.ts";
import type { TwitchEnvironment } from "../types.ts";

export type EmotesHandler = (env: Pick<TwitchEnvironment, "TWITCH_CONFIG">) => Promise<string>;

const defaultEmotesHandler: EmotesHandler = async environment =>
  formatEmoteGlossaryInstructions(await loadTwitchEmotes(environment));

/**
 * Optional emote glossary module; can be set to "kv", "disabled", or omitted
 * (defaults to "kv" when TWITCH_CONFIG is available so existing environments
 * work without extra boilerplate, while explicit "disabled" or custom handlers
 * allow easy swapping in/out).
 */
export function createEmotesModule(
  env: Pick<TwitchEnvironment, "TWITCH_CONFIG" | "MODULE_EMOTES">,
  handler: EmotesHandler = defaultEmotesHandler
): EmotesModule | null {
  const rawSelection = typeof env.MODULE_EMOTES === "string"
    ? env.MODULE_EMOTES.trim()
    : "";
  const selection = rawSelection ? rawSelection : "kv";

  return selectOptional<EmotesModule>(
    "emotes",
    selection,
    {
      kv: {
        async loadInstructions() {
          if (typeof env.TWITCH_CONFIG?.get === "function" && !(await isTwitchFeatureEnabled(env, "emotes"))) {
            return "";
          }
          return handler(env);
        },
        async matchForMessage(texts) {
          if (typeof env.TWITCH_CONFIG?.get !== "function") {
            return Object.freeze({});
          }
          if (!(await isTwitchFeatureEnabled(env, "emotes"))) {
            return Object.freeze({});
          }
          const glossary = await loadTwitchEmotes(env);
          return matchEmotesInMessage(glossary, texts);
        },
        async resolveForMessage(texts) {
          if (typeof env.TWITCH_CONFIG?.get !== "function") {
            return null;
          }
          if (!(await isTwitchFeatureEnabled(env, "emotes"))) {
            return null;
          }
          const glossary = await loadTwitchEmotes(env);
          const matched = matchEmotesInMessage(glossary, texts);
          return formatSupplementaryEmoteContext(matched);
        }
      }
    }
  );
}
