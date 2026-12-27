# Security policy

## Reporting a vulnerability

Do **not** include tokens, passwords, client secrets, EventSub secrets, setup/admin tokens, chat logs, raw secret-scanning reports, or private user data in a public GitHub issue or pull request.

Please report security vulnerabilities privately using **GitHub Security Advisories** (**Security → Advisories → Report a vulnerability** on this repository). Do not publish exploit details before maintainers have had an opportunity to assess and address the report.

## Credential exposure

If any credential was committed or exposed, treat it as compromised even if deleted from the current tree. Rotate immediately:

- `TWITCH_CLIENT_SECRET` (Twitch Developer Console)
- `TWITCH_EVENTSUB_SECRET` (regenerate and re-subscribe EventSub webhooks)
- `SETUP_TOKEN` and `ADMIN_TOKEN` (Cloudflare Worker secrets)
- **Stored Twitch OAuth tokens (`bot_oauth` and, when `channel:read:redemptions` is granted, `broadcaster_redemptions_oauth` in `TWITCH_TOKENS` / legacy `MICHANBOT_TOKENS` KV):**
  - **Important distinction:** Deleting a local KV record (`bot_oauth` or `broadcaster_redemptions_oauth`) only stops this Worker from using the stored copy — it does **not** revoke an exposed access or refresh token on Twitch. A compromised credential remains usable against Twitch until the OAuth authorization is revoked on Twitch itself.
  - **If compromise is suspected, follow all three steps in order:**
    1. **Revoke the authorization on Twitch:** Sign in to the affected Twitch account (bot account for `bot_oauth`, streamer account for `broadcaster_redemptions_oauth`) and disconnect the app in Twitch Settings (**Connections → Other Connections → Disconnect**), or revoke the token via Twitch's OAuth revocation endpoint.
    2. **Remove obsolete credentials from KV:** Delete `bot_oauth` or `broadcaster_redemptions_oauth` from `TWITCH_TOKENS` (or legacy `MICHANBOT_TOKENS`) KV immediately so the Worker stops holding or retrying the obsolete record without waiting for the next hourly validation cycle.
    3. **Reauthorize the appropriate account:** Reauthorize the bot account via `/admin → Core → Bot Account` (or `/oauth/start`) in an Incognito window, or reauthorize the streamer account via `/admin → Point Redemption` (or `/oauth/broadcaster/start?feature=redemptions`). Note that `channel:bot`-only broadcaster authorizations never store a broadcaster token.
  - **Automatic cleanup:** Both `bot_oauth` and `broadcaster_redemptions_oauth` are validated against Twitch (`GET https://id.twitch.tv/oauth2/validate`) on initial authorization and at least hourly thereafter; confirmed-revoked or mismatched tokens are deleted from KV automatically and surfaced in `/admin` (while temporary Twitch/network outages and stale concurrent refresh failures never delete or overwrite newer valid credentials). Changing the configured broadcaster account also removes obsolete `broadcaster_redemptions_oauth` credentials automatically so stale tokens cannot be reused for another channel.

## Data handling

This Worker verifies Twitch EventSub webhooks, stores OAuth tokens and non-secret validation status in `TWITCH_TOKENS` (or legacy `MICHANBOT_TOKENS`) KV, stores bot configuration and emote catalogs in `TWITCH_CONFIG` KV, and stores deduplication markers, setup state, and break reminders in `TWITCH_REMINDERS_DB` D1. Review [PRIVACY.md](PRIVACY.md) before deploying to a live channel.
