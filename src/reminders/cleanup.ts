import type { TwitchEnvironment } from "../types.ts";
import { cleanupOld, ensureTable } from "./repository.ts";
import { cleanupExpiredDeduplication, ensureDeduplicationTable } from "../delivery/dedup.ts";
import { SETTINGS, log } from "./shared.ts";

/**
 * Independent daily D1 retention maintenance.
 * Does not access Twitch, Brain, OAuth, or the reminder module selector.
 * A missing database or failed DELETE fails this scheduled invocation,
 * without changing any reminder's delivery status.
 */
export async function runReminderCleanup(env: TwitchEnvironment): Promise<void> {
  const db = env.TWITCH_REMINDERS_DB;

  if (!db || typeof db.prepare !== "function") {
    throw new Error("TWITCH_REMINDERS_DB unavailable.");
  }

  await ensureTable(db);
  await cleanupOld(db);
  await ensureDeduplicationTable(db);
  await cleanupExpiredDeduplication(db);

  log("reminder_cleanup_completed", {
    retentionDays: SETTINGS.retentionMs / 86400000
  });
}

