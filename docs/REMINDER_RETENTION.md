# D1 retention & daily cleanup

`michanbot-twitch` uses two distinct Cloudflare Cron Triggers declared in `wrangler.example.jsonc`:

| Cron (UTC) | Purpose |
| --- | --- |
| `* * * * *` | Checks whether Core and Break Reminder are enabled in `/admin` (ON by default) and `MODULE_REMINDERS="native"`, then checks live stream status and sends configured periodic break reminders. Skips immediately (with zero Twitch, D1, or Brain calls) when disabled in `/admin` or `"disabled"`, and skips when offline. |
| `0 0 * * *` | Independent daily D1 retention cleanup (`src/reminders/cleanup.ts`). Runs **even when the stream is offline, Break Reminder is off in `/admin`, or `MODULE_REMINDERS="disabled"`**. |

## What daily cleanup purges

1. **`twitch_break_reminders`** — deletes reminder history rows older than **30 days** (`SETTINGS.retentionMs`).
2. **`twitch_message_dedup`** — deletes expired EventSub enqueue markers (older than **1 hour**) and expired chat-delivery markers (older than **7 days**). Because cleanup runs daily at `0 0 * * *` UTC, expired rows can remain physically stored for up to ~24 hours past their logical cutoff.

Keep both cron expressions in `wrangler.jsonc` (`npm run deploy:check` and `npm run check:fork` enforce this).
