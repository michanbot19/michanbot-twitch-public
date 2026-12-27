# Privacy & Data Retention Policy

MiChanBot Twitch receives signed Twitch EventSub webhooks for a configured
channel, queues eligible chat messages and Channel Points redemptions for
`michanbot-brain`, delivers replies to Twitch chat, and optionally schedules
stream break reminders.

## What data is processed and stored

1. **Inbound Twitch EventSub events (in-flight)** — Verified
   `channel.chat.message` (including eligible ordinary chat messages, not only
   `@mentions`), Channel Points custom reward redemptions, and optional
   `channel.follow` (v2) payloads (message text, reward title/prompt,
   chatter/follower username/ID, and channel ID) are validated, enqueued to
   `REPLY_QUEUE` (or legacy `MICHANBOT_QUEUE`), and consumed by
   `michanbot-twitch` to call your `michanbot-brain` Worker over one-way
   Service Binding RPC (`BRAIN_SERVICE` / legacy `MICHANBOT_BRAIN`).
   `michanbot-twitch` itself does not persist chat message text, but your
   `michanbot-brain` Worker stores forwarded eligible chat messages in
   short-term D1 memory when `MODULE_MEMORY="d1"` is enabled.
2. **D1 deduplication, setup, and reminder storage (`TWITCH_REMINDERS_DB`)** — Stores:
   - `twitch_message_dedup`: short-lived EventSub message deduplication markers
     (1-hour logical retention for mention, redemption, follower enqueue, and
     optional diagnostic failure reply markers `diag:twitch:<channelId>:<messageId>`;
     7-day logical retention for confirmed chat-delivery markers). Because
     cleanup runs on the daily `0 0 * * *` UTC cron trigger, expired rows can
     remain in D1 for up to ~24 hours past their logical expiry (up to ~25
     hours for enqueue and diagnostic markers, and ~8 days for delivery
     markers).
   - `twitch_break_reminders`: stream break reminder schedule, send markers,
     and the bot's own generated reminder text (no viewer PII, used to avoid
     repeating recent reminders) retained for 30 days per
     [docs/REMINDER_RETENTION.md](docs/REMINDER_RETENTION.md) and cleaned up
     daily even when the stream is offline.
   - `twitch_setup_state`: one-time `/setup` completion latch so the setup
     wizard locks itself to `404` once completed.
3. **OAuth state, tokens, and validation status (`TWITCH_TOKENS` / legacy `MICHANBOT_TOKENS` KV)** — Stores
   short-lived OAuth CSRF state keys (`oauth_state:*`), the bot account's
   Twitch OAuth token (`bot_oauth`), non-secret periodic validation status
   metadata (`oauth_validation_status`: status, allowlisted reason code,
   timestamps, and user ID — never tokens or secrets), and—only when the
   broadcaster authorizes `channel:read:redemptions`—a read-only broadcaster
   token (`broadcaster_redemptions_oauth`) used exclusively by `/admin` to read
   the channel's custom Channel Points rewards. Broadcaster authorizations that
   request only `channel:bot` verify broadcaster identity and **immediately
   discard the broadcaster token** without storing it in KV.
   - **Periodic validation & retention:** Stored `bot_oauth` and
     `broadcaster_redemptions_oauth` tokens are validated on initial
     authorization and periodically thereafter (at least hourly via
     `GET https://id.twitch.tv/oauth2/validate` on the existing scheduled
     Worker), even when Core or individual features are paused. Temporarily
     disabling Point Redemption in `/admin` (or via `MODULE_REDEMPTIONS`)
     retains `broadcaster_redemptions_oauth` so re-enabling does not force
     reauthorization; changing the configured broadcaster account or revoking
     authorization on Twitch deletes `broadcaster_redemptions_oauth`
     automatically.
4. **Adapter configuration (`TWITCH_CONFIG` KV)** — Stores operator-authored
   Twitch instructions (`instructions`), optional channel emote glossary
   (`emotes`), emote reply settings & hourly verified emote catalog cache
   (`emote_usage`, `emote_usage:catalog:v2:<broadcaster_id>:<bot_id>`), optional
   Channel Points rules (`redemptions`), optional follower greeting config
   (`follows`), optional break reminder config (`reminders`), feature toggles
   (`features`), optional Developer Diagnostic Reply toggle (`diagnostic_reply`,
   OFF by default), non-secret broadcaster scope grant timestamps
   (`broadcaster_grants`, cleared automatically when the configured broadcaster
   account changes), and optional `/setup`-configured identity (`identity`,
   `redirect_uri`). No viewer chat history is stored in `TWITCH_CONFIG`.
5. **Observability and operational logs** — The Worker template enables
   Cloudflare Workers observability with persisted operational and invocation
   logs (`observability.logs.persist: true`, `invocation_logs: true`) and
   `observability.redact_query_string: true` (so OAuth callback query strings
   are redacted). Structured logs omit OAuth tokens, secrets, and raw upstream
   OAuth error payloads, but Cloudflare operational logs are governed by
   Cloudflare's separate retention controls rather than D1 cleanup.

## Third-party processing

- Chat messages, Channel Points prompts, and optional follower greeting events
  queued in `REPLY_QUEUE` (or legacy `MICHANBOT_QUEUE`) are sent to your configured
  `michanbot-brain` Worker via `BRAIN_SERVICE` (or legacy `MICHANBOT_BRAIN`) (see
  its `PRIVACY.md` and
  [Google's Gemini API Additional Terms](https://ai.google.dev/gemini-api/terms)
  for short-term D1 memory, language state, and Google Gemini API terms—including
  the 18+ operator requirement, the prohibition against using the API in channels
  or services directed towards or likely to be accessed by individuals under 18,
  regional Paid Services rules for the EEA/Switzerland/UK, and Unpaid vs. Paid
  data-handling rules).
- Outbound replies, stream status checks, bot usable-emote lookups
  (`GET /helix/chat/emotes/user` with bot scope `user:read:emotes` and
  `GET /helix/chat/emotes`), optional `/admin` custom Channel Points reward
  listing (`GET /helix/channel_points/custom_rewards` with read-only
  broadcaster scope `channel:read:redemptions`), optional cold-start public
  channel language lookups (`GET /helix/channels`, extracting only
  `broadcaster_language` when a viewer interacts without established language
  history—never for passive lurkers and never reading biographies, follows, or
  location), OAuth token exchanges/refreshes, and periodic hourly token
  validation (`GET https://id.twitch.tv/oauth2/validate`) communicate with
  Twitch's Helix and OAuth APIs over HTTPS.

Operators deploying this Worker should review Twitch's Developer Services
Agreement, Cloudflare's data-handling terms, and their Brain deployment's
privacy policy.

## Deletion and retention controls

- Daily automated cleanup runs via the `0 0 * * *` UTC Cloudflare Cron Trigger.
- Temporarily disabling Point Redemption preserves
  `broadcaster_redemptions_oauth` so re-enabling does not require
  reauthorization. Operators who want to permanently revoke access and stop
  retaining stored tokens should revoke the Twitch OAuth application grant in
  Twitch Settings (**Connections → Other Connections → Disconnect**) **and**
  delete `bot_oauth` and/or `broadcaster_redemptions_oauth` from
  `TWITCH_TOKENS` (or legacy `MICHANBOT_TOKENS`) KV to clear local copies immediately (deleting KV keys
  alone only removes local storage and does not revoke a token on Twitch; for
  suspected compromise, see [SECURITY.md](SECURITY.md)). Revoked tokens are
  also removed from KV automatically on the next hourly validation cycle, and
  changing the configured broadcaster account automatically removes obsolete
  `broadcaster_redemptions_oauth` and `broadcaster_grants`.
- Stored D1 deduplication or reminder rows can be cleared via Wrangler against
  `TWITCH_REMINDERS_DB` using `--config wrangler.jsonc` (or
  `--config wrangler.fork.jsonc` for isolated fork configs).
