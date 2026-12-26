import type { ReminderModule } from "./contracts.ts";
import { requireConfiguredString } from "../config/validation.ts";
import { selectOptional } from "./registry.ts";
import { runReminderCheck } from "../reminders.ts";
import type { TwitchEnvironment } from "../types.ts";

export type ReminderHandler = (env: TwitchEnvironment) => Promise<unknown>;

/** Optional cron module; disabling reminders never disables Twitch delivery. */
export function createReminderModule(
  env: TwitchEnvironment,
  handler: ReminderHandler = environment =>
    runReminderCheck(environment)
): ReminderModule | null {
  return selectOptional<ReminderModule>(
    "reminders",
    requireConfiguredString(env.MODULE_REMINDERS, "MODULE_REMINDERS"),
    {
      native: {
        async check() {
          await handler(env);
        }
      }
    }
  );
}
