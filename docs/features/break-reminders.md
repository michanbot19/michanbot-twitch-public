# Stream Break Reminders

> Back to [MiChanBot Twitch README](../../README.md)

Posts gentle, varied self-care reminders (stretching, water, resting eyes, posture) while your stream is live, pausing automatically when you are offline. **ON by default** (can be switched off anytime in `/admin → Break Reminder`, and automatically paused when `/admin → Core` is off).

## How it works

1. **1-minute Cron check (`* * * * *`):** Every minute, the Worker checks if Core and Break Reminder are enabled and queries Twitch Helix (`GET /helix/streams`) to see if your channel is live.
2. **Interval alignment:** Reminder slots are computed from Twitch's `stream.started_at`:
   - No reminder is sent before the first full interval (`elapsed < intervalMinutes`).
   - At each multiple (`slot = floor(elapsed / interval)`), the reminder is due within a **150-second grace window**.
3. **Duplicate-safe & live-verified delivery:**
   - Atomically claims `(stream_id, slot)` in D1 (`twitch_break_reminders`) before generating text.
   - Feeds up to the **last 3 sent reminders** from the current stream to Brain so wording stays varied.
   - Re-checks Twitch live status and confirms the **same `stream_id` and `started_at`** (and grace window) right before posting to chat, preventing late reminders after a stream ends or restarts.
   - Applies Emote Replies formatting if enabled.
4. **Retention:** A daily UTC midnight Cron (`0 0 * * *`) purges reminder records older than **30 days**.

## Configuration & defaults

Configured in `/admin → Break Reminder` (stored in `TWITCH_CONFIG["reminders"]`):

| Setting | Default | Allowed range / values |
| --- | --- | --- |
| Enabled | **ON** (`true`) | Toggle in `/admin` (or `MODULE_REMINDERS="disabled"` kill switch) |
| Interval | **30 minutes** | Whole number **5–240** minutes |
| Language | `"English"` (or `REMINDER_LANGUAGE` var) | `"English"`, `"Thai"`, or `"Japanese"` |
| Custom instructions | Built-in gentle self-care prompt | **1–2,000** characters |
| Max output length | **250 characters** | Enforced during generation |

No extra Twitch OAuth scopes are required beyond Core. You can also click **Send Sample Now** in `/admin → Break Reminder` (`POST /admin/api/reminders/sample`) to generate and post a sample reminder to Twitch chat immediately using your current form settings—this works even while offline and does not claim or disturb scheduled live reminder slots in D1.

## Limitations & edge cases

- **No retry for missed/failed slots:** If Cloudflare Cron is delayed beyond the 150-second grace window, or if Gemini or Twitch fails for a slot, that slot is recorded as `skipped` or `failed` and is **not** retried—the bot waits for the next interval.
- **Stream restarts reset the timer:** Because slots are keyed by Twitch's `stream_id` and `started_at`, a disconnect that creates a new Twitch stream session restarts the countdown from 0.
- **Changing the interval mid-stream recalculates slots:** New slots are evaluated against the current stream's `started_at`, which can shift when the next reminder fires.
- **Fixed language (3 choices):** Reminders use the configured `English`, `Thai`, or `Japanese` setting (they do not use per-viewer Language Adaptation). Thai reminders additionally require at least 5 Thai characters to pass validation.
- **Not saved to chat memory:** Reminders are sent directly via Brain's `generateText()` RPC over `BRAIN_SERVICE` (or legacy `MICHANBOT_BRAIN`) and are not inserted into Brain's `chat_messages` table.

## Related docs

- [Reminder Retention Policy](../REMINDER_RETENTION.md)
- [Module Architecture](../MODULES.md)
