import type { RemindersDatabase } from "../types.ts";
import { SETTINGS } from "./shared.ts";

export async function ensureTable(db: RemindersDatabase): Promise<void> {
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS twitch_break_reminders (
      stream_id TEXT NOT NULL,
      slot INTEGER NOT NULL,
      status TEXT NOT NULL,
      message_text TEXT,
      created_at INTEGER NOT NULL,
      delivered_at INTEGER,
      PRIMARY KEY (stream_id, slot)
    )
  `).run();
}

export async function claimSlot(db: RemindersDatabase, streamId: string, slot: number): Promise<boolean> {
  const result = await db.prepare(`
    INSERT OR IGNORE INTO twitch_break_reminders
      (stream_id, slot, status, message_text,
       created_at, delivered_at)
    VALUES (?, ?, 'claimed', NULL, ?, NULL)
  `).bind(
    streamId,
    slot,
    Date.now()
  ).run();

  return result.meta?.changes === 1;
}

export async function updateSlot(
  db: RemindersDatabase,
  streamId: string,
  slot: number,
  status: string,
  text: string | null = null
): Promise<void> {
  await db.prepare(`
    UPDATE twitch_break_reminders
    SET status = ?,
        message_text = ?,
        delivered_at = ?
    WHERE stream_id = ?
      AND slot = ?
  `).bind(
    status,
    text,
    status === "sent" ? Date.now() : null,
    streamId,
    slot
  ).run();
}

export async function loadPrevious(db: RemindersDatabase, streamId: string): Promise<string[]> {
  const result = await db.prepare(`
    SELECT message_text
    FROM twitch_break_reminders
    WHERE stream_id = ?
      AND status = 'sent'
      AND message_text IS NOT NULL
    ORDER BY slot DESC
    LIMIT 3
  `).bind(streamId).all();

  return (result.results || [])
    .map(row => String(row.message_text || ""))
    .filter(Boolean);
}

export async function cleanupOld(db: RemindersDatabase): Promise<void> {
  await db.prepare(`
    DELETE FROM twitch_break_reminders
    WHERE created_at < ?
  `).bind(
    Date.now() - SETTINGS.retentionMs
  ).run();
}
