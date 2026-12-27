import type { TwitchQueueBatch } from "./types.ts";
import ExistingTwitchWorker from "./worker-core.ts";
import { resolveEffectiveEnv } from "./config/identity.ts";
import { runScheduledOAuthValidation } from "./oauth/validation.ts";
import { handleTwitchQueue } from "./queue/consumer.ts";
import { REMINDER_CHECK_CRON, dispatchReminderCron } from "./reminders/schedule.ts";

// Twitch chat, EventSub, OAuth and RPC are inherited
// from the existing Worker in worker-core.ts.
//
// This entrypoint also owns the Cloudflare Queue consumer for one-way
// Twitch → Brain chat orchestration, plus scheduled break reminders and
// periodic hourly OAuth token validation.

export default class MiChanBotTwitch
  extends ExistingTwitchWorker {

  async queue(batch: TwitchQueueBatch): Promise<void> {
    await handleTwitchQueue(batch, this.env);
  }

  async scheduled(controller: { cron: string; scheduledTime?: number }): Promise<void> {
    const effectiveEnv = await resolveEffectiveEnv(this.env);
    let scheduledError: unknown = null;

    try {
      const handled = await dispatchReminderCron(controller.cron, effectiveEnv);
      if (!handled) {
        // Preserve any optional scheduled handler on the parent class.
        const parent = ExistingTwitchWorker.prototype as unknown as {
          scheduled?: (controller: { cron: string; scheduledTime?: number }) => Promise<void>;
        };
        if (typeof parent.scheduled === "function") {
          await parent.scheduled.call(this, controller);
        }
      }
    } catch (error) {
      scheduledError = error;
    }

    // Validate stored OAuth tokens at least hourly on the minute cron,
    // regardless of whether Core, Break Reminder, or Point Redemption are paused.
    if (controller.cron === REMINDER_CHECK_CRON) {
      await runScheduledOAuthValidation(effectiveEnv, {
        now: typeof controller.scheduledTime === "number" && Number.isFinite(controller.scheduledTime)
          ? controller.scheduledTime
          : Date.now()
      });
    }

    if (scheduledError) {
      throw scheduledError;
    }
  }
}
