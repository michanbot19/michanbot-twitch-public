# Setup Wizard, Admin Dashboard & Debug Diagnostics

> Back to [MiChanBot Twitch README](../../README.md)

Browser-based setup, configuration, and troubleshooting UI built directly into `michanbot-twitch`—styled with MiChanBot's shared Milk & Lavender pastel palette, with no CLI required for day-to-day management.

## How it works

### One-time Setup Wizard (`/setup`)
- Armed **only** when the `SETUP_TOKEN` secret (≥ 16 characters) is configured AND the D1 self-destruct latch (`twitch_setup_state`) has not been tripped.
- Uses neutral **Twitch Bot Setup** branding and an HTTP-only 30-minute session cookie + CSRF header.
- Guides account linking (Streamer + Bot), OAuth grants, Twitch platform instructions (including an offline-safe starter template that does not assume live status), and initial EventSub registration.
- **Step 4 OAuth status refresh:** Automatically refreshes wizard status when you return to the `/setup` tab (via debounced, deduplicated `visibilitychange` / `window.focus` listeners while `/setup` is active) and includes a dedicated **Refresh OAuth Status** button inside Step 4 with clear inline connection feedback after completing Bot OAuth in an Incognito window or Streamer OAuth in another tab. Both automatic and manual refreshes only hydrate form fields on initial load and preserve all unsaved user edits (including deliberately emptied fields), while refreshes triggered after successful configuration saves always fetch fresh status and ignore stale pre-mutation responses.
- **Streamer OAuth token handling:** Flows granting only `channel:bot` (Core / Mention Replies) discard the broadcaster token immediately; flows granting `channel:read:redemptions` (Point Redemption or combined `/setup`) store only a read-only broadcaster token in `TWITCH_TOKENS["broadcaster_redemptions_oauth"]` so `/admin → Point Redemption` can list custom rewards directly from Twitch. Changing the configured Streamer account in `/setup` or `/admin` automatically removes obsolete `broadcaster_redemptions_oauth` and `broadcaster_grants` so stale credentials cannot be reused for another broadcaster.
- **Periodic Twitch OAuth validation:** Both `bot_oauth` and `broadcaster_redemptions_oauth` are validated against `GET https://id.twitch.tv/oauth2/validate` on initial authorization and at least hourly via the existing minute cron trigger (independently of Core or feature toggles, as required by Twitch for any stored OAuth session). Scheduled validation proactively refreshes slightly ahead of on-demand helpers, persists refreshed tokens with a single KV write, checks the stored KV record and validation status before mutating or deleting so concurrent refresh/reauthorization races preserve newer valid credentials, keeps credentials intact on temporary network/5xx errors, and deletes confirmed revocations from KV while surfacing an actionable **Authorization revoked** reconnect status in `/admin`. (For suspected compromise, always revoke the app on Twitch before clearing KV and reauthorizing; see [SECURITY.md](../../SECURITY.md).)
- **Self-destructs permanently** upon completion: sets `setup_completed = "1"` in D1 so all `/setup` routes immediately return **HTTP 404** globally.

### Admin Dashboard (`/admin`)
- Armed **only** when the `ADMIN_TOKEN` secret (≥ 16 characters) is configured (returns **HTTP 404** otherwise).
- Uses neutral **Twitch Bot Admin** branding on the unlock page and initial shell, dynamically updating the sidebar brand title (and page title) to your configured bot's Twitch display name/username once `/admin/api/config` loads.
- Uses an HTTP-only **2-hour session cookie** + CSRF header.
- Organized into three sidebar sections:
  - **Core (ON by default):** Master kill switch for **all** Twitch features, **Streamer & Bot Account** setup/OAuth reconnects (including **Copy Login URL** with a bot-account/Incognito hint, plus revoked-authorization and pending-validation status notices), and shared **Platform Instructions**. Turning Core OFF pauses Mention Replies, Emotes, Break Reminder, Point Redemption, Follower Greeting, outbound delivery, and diagnostic replies — and **hides the Features group** in the sidebar while keeping Core and Developer accessible and preserving individual switch states, saved configs, and stored OAuth tokens (hourly OAuth validation continues while tokens remain stored).
  - **Features** *(shown when Core is ON)*:
    1. **Mention Replies (ON by default):** Independent ON/OFF switch for replying to incoming `@mentions` and native Twitch replies, plus `channel.chat.message` EventSub status and permissions.
    2. **Emotes (ON by default):** Independent ON/OFF switch for emote understanding and Twitch-verified emote replies; automatically lists all custom emotes from the streamer's channel grouped by Twitch tier/type (**Follower**, **Tier 1 Sub**, **Tier 2 Sub**, **Tier 3 Sub**, **Bits**, and **Custom / Other**) with two concise access badges per tier (e.g. **Following** + **Can send**, **Not Tier 1 Sub** + **Can't send**), a meaning placeholder, custom/global emote support, and `user:read:emotes` verification status.
    3. **Break Reminder (ON by default):** Independent ON/OFF switch, settings for periodic live stream break reminders (interval, language, custom instructions), and a **Send Sample Now** button to post an immediate sample reminder to Twitch chat without affecting scheduled D1 slots.
    4. **Point Redemption (OFF by default):** Independent ON/OFF switch, `channel:read:redemptions` permission popup, automatic listing of custom Channel Points rewards from the streamer's Twitch channel grouped into **Active Channel Rewards**, **Disabled on Twitch**, and **Custom / Other** (with icons, point costs, `No reply` / `1 reply` / `N replies` summaries, background Reward ID matching on save, and weighted prompts), plus **+ Add Custom Reward**. Temporarily turning Point Redemption OFF retains `broadcaster_redemptions_oauth` so re-enabling does not force reauthorization.
    5. **Follower Greeting (OFF by default):** Independent ON/OFF switch, `moderator:read:followers` permission popup, and weighted greeting prompts.
  - **Developer** *(separated below a divider; stays visible when Core is OFF)*:
    - **Debug — Diagnostic Reply (OFF by default):** Single ON/OFF toggle (`TWITCH_CONFIG["diagnostic_reply"]`, no text fields). When ON (and Core is ON), if MiChanBot fails to generate or send a reply, it posts a short, secret-free diagnostic message in Twitch chat explaining why it failed (rate limit, Gemini daily quota exhausted, Gemini HTTP 429/API error, missing configuration, context rejection, or Twitch delivery failure). Normal single-attempt successful replies, ordinary chat, and `!` commands are unaffected.
    - **Experimental:** Reserved for upcoming preview features (displays `"There are currently no experimental features available."` when none are active).

### Developer Diagnostics & Admin Debug APIs
- **Diagnostic Reply (`PUT /admin/api/developer/diagnostic-reply`):** Deduplicated per message ID in D1 (`twitch_message_dedup` key `diag:twitch:<channelId>:<messageId>`, **1-hour** logical expiry, physically purged by the daily `0 0 * * *` UTC cleanup cron within **~25 hours**). Because diagnostic markers are stored separately from normal reply delivery markers (`sent:twitch:...`), a **retryable** failure (such as a temporary Gemini HTTP 429 or transient delivery/network error) may post a diagnostic message in Twitch chat **before** a subsequent Cloudflare Queue retry succeeds and posts the normal reply. Strictly uses an allowlisted failure formatter so tokens, API keys, persona text, and raw provider responses can never leak to Twitch chat.
- **Admin Debug API endpoints (`/admin/api/debug/health`, `/admin/api/debug/test-reply`):** Retained behind admin session cookie + CSRF auth for programmatic health checks and synchronous one-way pipeline tests (Twitch preflight & context → Brain `diagnoseTwitchReply()` via `BRAIN_SERVICE` → local Twitch chat delivery) without exposing secrets.

## Limitations & edge cases

- **Single shared admin token (no multi-user accounts/RBAC):** Anyone with `ADMIN_TOKEN` has full `/admin` access; rotate the secret in Cloudflare Dashboard if exposed.
- **`/setup` cannot be reopened from the UI:** Once completed, `/setup` stays 404 permanently unless you manually clear the `twitch_setup_state` row in D1 (use `/admin` for all ongoing changes).
- **Diagnostic Reply requires outbound Twitch chat access and Core ON (and can fire before a retry succeeds):** If the failure itself is a revoked bot OAuth token, invalid Twitch credentials, or Core switched OFF, the bot cannot post a diagnostic message in Twitch chat—check Cloudflare Worker Observability Logs in that case. On retryable failures (for example transient Gemini 429 or temporary delivery errors), a `[Diagnostic]` message may appear in chat before a later Queue retry succeeds and posts the actual reply.
- **KV settings have ~60s eventual consistency:** Edits in `/admin` (instructions, emotes, redemptions, feature flags, diagnostic reply) may take up to a minute to reflect everywhere at Cloudflare's edge (except Follower Greeting OFF, which deletes the EventSub subscription immediately).
- **Core Persona is edited in Brain, not `/admin`:** `michanbot-twitch`'s `/setup` and `/admin` manage Twitch-side identity and instructions in `TWITCH_CONFIG` KV (and send the configured bot handle directly to Brain on every request—no separate `BOT_LOGIN` var is required in Brain); Brain's shared `gemini:persona:core` lives in `michanbot-brain`'s `BRAIN_CONFIG` KV.

## Related docs

- [Setup Step 3 — Deploy & Run `/setup`](../setup/03-deploy-and-oauth.md)
- [Setup Step 4 — Customize in `/admin`](../setup/04-eventsub-and-admin.md)
- [Configuration Hardening](../CONFIGURATION_HARDENING.md)
