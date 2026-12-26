/** Unchanged reminder schedule defaults and log fields, shared by feature modules. */
export interface StreamStatus {
  online: boolean;
  streamId: string | null;
  startedAt: string | null;
}
export interface ReminderTiming {
  due: boolean;
  reason: string;
  slot?: number;
  target?: number;
  scheduledAt?: string;
  nextReminderAt?: string;
}
export interface ReminderDelivery {
  delivered: boolean;
  reason?: string;
  twitchMessageId?: string | null;
}

export const SETTINGS = {
  intervalMs: 30 * 60 * 1000,
  graceMs: 150 * 1000,
  maxLength: 250,
  retentionMs: 30 * 86400000,
  timeoutMs: 15000
};

export function log(event: string, fields: Record<string, unknown> = {}, error = false): void {
  const output = JSON.stringify({
    component: "michanbot-twitch",
    module: "twitch_reminders",
    event,
    timestamp: new Date().toISOString(),
    ...fields
  });

  if (error) {
    console.error(output);
  } else {
    console.log(output);
  }
}
