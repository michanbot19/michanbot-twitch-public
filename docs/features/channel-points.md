# Channel Points Redemptions

> Back to [MiChanBot Twitch README](../../README.md)

Reacts in character when viewers redeem configured custom Channel Points rewards—both **1-click rewards** and rewards with viewer text input.

## How it works

1. **Live channel reward listing in `/admin → Point Redemption`:**
   - Fetches the streamer's custom Channel Points rewards directly from Twitch via `GET /helix/channel_points/custom_rewards?broadcaster_id=<broadcaster_id>`, using a read-only broadcaster OAuth token (`channel:read:redemptions`) stored under `TWITCH_TOKENS["broadcaster_redemptions_oauth"]` (or legacy `MICHANBOT_TOKENS`) and refreshed automatically.
   - Lists rewards grouped into **Active Channel Rewards**, **Disabled on Twitch**, and **Custom / Other** (hiding empty sections), sorted with configured rewards first, then by point cost ascending, then A→Z—complete with Twitch reward icons, point costs, paused status, and concise reply counts (`No reply`, `1 reply`, or `N replies · ...`).
   - Channel rewards with no prompt filled in are shown ready to configure and safely omitted from KV on save. Saving a channel reward keys it by its stable **Twitch Reward ID (UUID)** so renaming the reward on Twitch no longer breaks the rule.
   - Existing title-keyed rules matching a live channel reward are automatically paired in `/admin` (upgrading to its Reward ID on save), and you can still add manual rules via **+ Add Custom Reward**.
2. **Matching rules:** When a viewer redeems a reward, `michanbot-twitch` looks up `TWITCH_CONFIG["redemptions"]`:
   - Matches by exact **Reward ID** first, then by **case-insensitive trimmed Reward Title**.
   - Unmatched or disabled rules are ignored cleanly.
3. **Prompts & weighted variants:** Each rule can have either a single prompt or up to **20 weighted prompt variants** (`1–1,000` characters each). When multiple variants exist, one is rolled randomly by weight (`crypto.getRandomValues`) per redemption.
4. **Language selection:** Each rule supports `auto`, `English`, `Thai`, or `Japanese`:
   - When set to `auto`, Brain checks the viewer's redemption text (if any), then their own chat history, optional Language Adaptation, or `DEFAULT_LANGUAGE`—**explicitly skipping other viewers' recent channel chat** so unrelated chatters do not change the redeemer's reply language.
5. **Isolation & deduplication:** Redemptions bypass the `@mention` gate, are **never** saved into `chat_messages` memory, and are deduplicated by `redemption:<redemption_id>`.

## Configuration & defaults

- **Toggle:** `/admin → Point Redemption` (OFF by default; toggleable in `/admin`; can also be globally disabled via `MODULE_REDEMPTIONS="disabled"`). Temporarily disabling Point Redemption pauses redemption reactions while **retaining** `broadcaster_redemptions_oauth` so re-enabling does not force reauthorization (periodic hourly `/oauth2/validate` continues while the token remains stored).
- **Required Twitch permission:** Broadcaster `channel:read:redemptions` (read-only; persisted under `TWITCH_TOKENS["broadcaster_redemptions_oauth"]` or legacy `MICHANBOT_TOKENS` for `/admin` reward listing; `channel:bot`-only flows discard the broadcaster token immediately).
- **Credential lifecycle:** `broadcaster_redemptions_oauth` is validated on initial authorization and at least hourly via Twitch's `/oauth2/validate` endpoint (distinguishing expired tokens that refresh cleanly, confirmed revocations that delete the obsolete KV record and flag `/admin`, temporary Twitch/network outages, and stale concurrent refresh failures that preserve newer valid credentials). Changing the configured broadcaster account automatically removes obsolete `broadcaster_redemptions_oauth` and `broadcaster_grants` so stale credentials cannot be reused for a different broadcaster. To permanently revoke access and stop retaining the token, disconnect the app in Twitch Settings (**Connections → Other Connections → Disconnect**) **and** delete `broadcaster_redemptions_oauth` from `TWITCH_TOKENS` (or legacy `MICHANBOT_TOKENS`) KV (deleting the local KV record alone does not revoke an exposed token on Twitch; see [SECURITY.md](../../SECURITY.md)).
- **EventSub subscription:** `channel.channel_points_custom_reward_redemption.add` v1.
- **Admin limits:** Up to **200 rules** (Twitch allows up to **50** custom rewards per channel), up to **20 weighted prompts** per rule, **1,000 characters** per prompt.

## Limitations & edge cases

- **Requires Twitch Affiliate or Partner:** Twitch only offers Channel Points on Affiliate/Partner channels (non-Affiliate/Partner channels receive HTTP 403 from Twitch, which `/admin` surfaces clearly).
- **Existing setups need one Streamer re-authorization to list rewards:** Broadcasters who authorized `channel:read:redemptions` before read-only token storage was added will see an **Authorize Streamer** prompt in `/admin → Point Redemption` (existing EventSub redemptions and saved rules continue working in the meantime).
- **Renaming a reward breaks manually keyed title rules:** Channel rewards saved from the live Twitch list are keyed by Reward ID and survive renames; manually added title-keyed rules still stop matching if renamed on Twitch until updated in `/admin`.
- **No automatic reward fulfillment or refund:** The bot only posts a chat reaction; it does not mark redemptions as fulfilled or issue refunds via the Twitch API.
- **Viewer input is capped at 500 characters** and treated strictly as untrusted data (cannot override your reward prompt).
- **Subject to rate limits & Gemini quota:** Redemption bursts share the same per-user, per-channel, and Gemini limits as chat replies.
- **Malformed KV JSON fails safe:** Invalid redemption config is logged and skipped (returning 200 OK to Twitch so EventSub is not revoked).
- **KV propagation delay:** Toggling rules or the feature switch in `/admin` can take up to ~60 seconds to propagate across Cloudflare KV edge caches.

## Related docs

- [Setup Step 4 — Customize in `/admin`](../setup/04-eventsub-and-admin.md)
- [Language Detection (Brain)](https://github.com/michanbot19/michanbot-brain-public/blob/main/docs/features/language-detection.md)
