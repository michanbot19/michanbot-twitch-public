import type { RemindersDatabase, TwitchEnvironment } from "../types.ts";
import type { DeliveryRequest } from "../modules/contracts.ts";
import { CONFIG } from "../config.ts";

/** Required duplicate protection. Binding failures never permit an untracked send. */
export function assertDeliveryDeduplicationStore(env: TwitchEnvironment): void {
  if (
    !env.TWITCH_REMINDERS_DB ||
    typeof env.TWITCH_REMINDERS_DB.prepare !== "function"
  ) {
    throw new Error(
      "TWITCH_REMINDERS_DB binding unavailable"
    );
  }
}

export const assertDeliveryTokenStore = assertDeliveryDeduplicationStore;

export async function ensureDeduplicationTable(db: RemindersDatabase): Promise<void> {
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS twitch_message_dedup (
      dedup_key TEXT PRIMARY KEY,
      expires_at INTEGER NOT NULL
    )
  `).run();
}

export async function cleanupExpiredDeduplication(
  db: RemindersDatabase,
  now = Date.now()
): Promise<void> {
  await db.prepare(`
    DELETE FROM twitch_message_dedup
    WHERE expires_at < ?
  `).bind(now).run();
}

export function deliverySentKey(input: DeliveryRequest): string {
  return `sent:twitch:${input.channelId}:${input.messageId}`;
}

/** Check whether a reply for this message has already been delivered in D1. */
export async function isDeliveryDuplicate(env: TwitchEnvironment, input: DeliveryRequest): Promise<boolean> {
  assertDeliveryDeduplicationStore(env);
  const db = env.TWITCH_REMINDERS_DB;
  await ensureDeduplicationTable(db);
  const sentKey = deliverySentKey(input);
  const legacySentKey = `sent:${input.messageId}`;
  const result = await db.prepare(`
    SELECT dedup_key
    FROM twitch_message_dedup
    WHERE dedup_key IN (?, ?)
      AND expires_at >= ?
    LIMIT 1
  `).bind(sentKey, legacySentKey, Date.now()).all();
  return Boolean(result.results && result.results.length > 0);
}

/** Only called after Twitch acknowledges a successful send. */
export async function markDeliverySent(env: TwitchEnvironment, input: DeliveryRequest): Promise<void> {
  assertDeliveryDeduplicationStore(env);
  const db = env.TWITCH_REMINDERS_DB;
  await ensureDeduplicationTable(db);
  await db.prepare(`
    INSERT OR REPLACE INTO twitch_message_dedup
      (dedup_key, expires_at)
    VALUES (?, ?)
  `).bind(
    deliverySentKey(input),
    Date.now() + CONFIG.deliveryDeduplicationSeconds * 1000
  ).run();
}

