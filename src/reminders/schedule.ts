import type { TwitchEnvironment } from "../types.ts";
import { createReminderModule } from "../modules/reminders.ts";
import { runReminderCleanup } from "./cleanup.ts";

/** Cron expressions must match wrangler.jsonc exactly. Cloudflare evaluates them in UTC. */
export const REMINDER_CHECK_CRON = "* * * * *";
export const REMINDER_CLEANUP_CRON = "0 0 * * *";

export interface ScheduledReminderHandlers {
  check(): Promise<void>;
  cleanup(): Promise<void>;
}

/**
 * Keep sending and maintenance independently scheduled.
 * Inject handlers for tests without needing Cloudflare WorkerEntrypoint.
 * Unknown schedules remain available to the Worker's parent handler.
 */
export async function dispatchReminderCron(
  cron: string,
  env: TwitchEnvironment,
  handlers?: ScheduledReminderHandlers
): Promise<boolean> {
  switch (cron) {
    case REMINDER_CHECK_CRON:
      if (handlers) {
        await handlers.check();
      } else {
        // The optional reminder selector is used only for the send schedule.
        await createReminderModule(env)?.check();
      }
      return true;

    case REMINDER_CLEANUP_CRON:
      if (handlers) {
        await handlers.cleanup();
      } else {
        // Independent of MODULE_REMINDERS and MODULE_DELIVERY selection.
        await runReminderCleanup(env);
      }
      return true;

    default:
      return false;
  }
}
