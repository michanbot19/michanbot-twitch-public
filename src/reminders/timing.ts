import { SETTINGS } from "./shared.ts";
import type { StreamStatus, ReminderTiming } from "./shared.ts";

export function calculateTiming(
  stream: StreamStatus,
  now = Date.now(),
  intervalMs = SETTINGS.intervalMs
): ReminderTiming {
  if (!stream.online || !stream.startedAt) {
    return {
      due: false,
      reason: "offline"
    };
  }

  const start = Date.parse(stream.startedAt);

  if (!Number.isFinite(start)) {
    return {
      due: false,
      reason: "invalid_start_time"
    };
  }

  const effectiveIntervalMs =
    Number.isFinite(intervalMs) && intervalMs > 0
      ? intervalMs
      : SETTINGS.intervalMs;

  const elapsed = now - start;

  if (elapsed < effectiveIntervalMs) {
    return {
      due: false,
      reason: "too_early",
      nextReminderAt: new Date(
        start + effectiveIntervalMs
      ).toISOString()
    };
  }

  const slot = Math.floor(
    elapsed / effectiveIntervalMs
  );

  const target =
    start + slot * effectiveIntervalMs;

  const late = now - target;

  return {
    due: late >= 0 && late <= SETTINGS.graceMs,
    reason:
      late >= 0 && late <= SETTINGS.graceMs
        ? "due"
        : "outside_grace_window",
    slot,
    target,
    scheduledAt: new Date(target).toISOString(),
    nextReminderAt: new Date(
      start + (slot + 1) * effectiveIntervalMs
    ).toISOString()
  };
}
