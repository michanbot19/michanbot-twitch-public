import type { RemindersDatabase, TwitchEnvironment } from "../types.ts";

/** Minimum length for the one-time SETUP_TOKEN bootstrap secret. */
export const MIN_SETUP_TOKEN_LENGTH = 16;

const SETUP_COMPLETED_KEY = "setup_completed";

export function isSetupTokenArmed(env: Pick<TwitchEnvironment, "SETUP_TOKEN">): boolean {
  return (
    typeof env.SETUP_TOKEN === "string" &&
    env.SETUP_TOKEN.trim().length >= MIN_SETUP_TOKEN_LENGTH
  );
}

export async function ensureSetupStateTable(db: RemindersDatabase): Promise<void> {
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS twitch_setup_state (
      state_key TEXT PRIMARY KEY,
      state_value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `).run();
}

/**
 * Strongly-consistent D1 latch indicating whether /setup has self-destructed.
 * Fails closed (returns true / locked) if TWITCH_REMINDERS_DB is missing so
 * /setup can never run without a durable self-destruct latch.
 */
export async function isSetupCompleted(
  env: Pick<TwitchEnvironment, "TWITCH_REMINDERS_DB">
): Promise<boolean> {
  if (!env.TWITCH_REMINDERS_DB || typeof env.TWITCH_REMINDERS_DB.prepare !== "function") {
    return true;
  }

  await ensureSetupStateTable(env.TWITCH_REMINDERS_DB);
  const result = await env.TWITCH_REMINDERS_DB.prepare(`
    SELECT state_value
    FROM twitch_setup_state
    WHERE state_key = ?
    LIMIT 1
  `).bind(SETUP_COMPLETED_KEY).all();

  const row = result.results?.[0];
  return row?.state_value === "1";
}

/**
 * Permanently latch setup_completed = "1" in D1 so all /setup routes
 * immediately return 404 Not Found globally.
 */
export async function markSetupCompleted(
  env: Pick<TwitchEnvironment, "TWITCH_REMINDERS_DB">,
  now = Date.now()
): Promise<void> {
  if (!env.TWITCH_REMINDERS_DB || typeof env.TWITCH_REMINDERS_DB.prepare !== "function") {
    throw new Error("TWITCH_REMINDERS_DB binding is required to lock setup state.");
  }

  await ensureSetupStateTable(env.TWITCH_REMINDERS_DB);
  await env.TWITCH_REMINDERS_DB.prepare(`
    INSERT OR REPLACE INTO twitch_setup_state
      (state_key, state_value, updated_at)
    VALUES (?, '1', ?)
  `).bind(SETUP_COMPLETED_KEY, now).run();
}

/**
 * /setup is only reachable when:
 * 1. SETUP_TOKEN secret is explicitly configured (>= 16 chars), AND
 * 2. TWITCH_REMINDERS_DB is bound, AND
 * 3. setup_completed has NOT been latched in D1.
 *
 * Existing production deployments without SETUP_TOKEN always return 404.
 */
export async function isSetupAvailable(
  env: Pick<TwitchEnvironment, "SETUP_TOKEN" | "TWITCH_REMINDERS_DB">
): Promise<boolean> {
  if (!isSetupTokenArmed(env)) {
    return false;
  }
  return !(await isSetupCompleted(env));
}
