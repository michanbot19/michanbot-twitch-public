# Chat Replies

> Back to [MiChanBot Twitch README](../../README.md)

The core feature of MiChanBot Twitch: listens to your Twitch channel chat via EventSub webhooks and posts in-character replies when viewers talk directly to your bot.

## How it works

1. **Triggers:**
   - **Direct `@mention`:** Any chat message containing `@<bot_login>` (case-insensitive, word-bounded).
   - **Native Twitch Reply:** Replying directly to a message via Twitch's Reply button (which includes `@<bot_login>` in the message text). Brain receives the replied-to message text (`parent_message_body`, up to 1,000 characters) along with parent and thread-starter author metadata (`parent_user_login` and optional `thread_user_login` / `thread_user_id`) as primary conversational context so multi-participant reply threads keep participants distinct.
   - **Shared Chat:** Messages from partner channels in a Twitch Shared Chat session are tagged with their source channel login so the bot does not confuse guest chatters with your broadcaster.
2. **Ignored messages:**
   - Ordinary chat without `@<bot_login>` is forwarded via Twitch's Queue consumer (`REPLY_QUEUE` / legacy `MICHANBOT_QUEUE`) to Brain **only** to update short-term chat memory (no reply generated and no live stream lookup).
   - Messages starting with `!` (for example `!so @bot` or `!lurk @bot`) are never replied to so MiChanBot does not clash with other chat bots.
   - Messages sent by the bot account itself are ignored.
3. **One-way Twitch → Brain orchestration & stream status awareness:** `michanbot-twitch` owns both the producer and consumer of its Cloudflare Queue (`REPLY_QUEUE` / legacy `MICHANBOT_QUEUE`). Before calling Brain's `processTwitchMessage()` RPC over `BRAIN_SERVICE` (or legacy `MICHANBOT_BRAIN`) for an eligible mention, redemption, or follow, `michanbot-twitch` checks Twitch Helix (`GET /helix/streams`) to pass trusted platform instructions with **live**, **offline**, or **unknown** stream status (gracefully degrading to `unknown` if Twitch is temporarily unreachable) along with its configured `botLogin`. Every Queue delivery attempt (including retries) passes through Brain's rate-limit checks so pre-Brain failures cannot bypass rate limits; when cold-start language adaptation requests a viewer broadcast-language hint, Twitch looks up public `broadcaster_language` locally and resumes the same attempt without double-charging rate limits—no reverse Brain → Twitch service binding is needed.
4. **Delivery & deduplication:**
   - Replies returned by Brain are posted directly by `michanbot-twitch` via Twitch Helix (`POST /helix/chat/messages`) prefixed with `@<viewer_username> `, followed by a best-effort `finalizeTwitchDelivery()` call to commit or release viewer language-adaptation state.
   - Enqueue deduplication (1 hour) and delivery deduplication (7 days) in D1 (`TWITCH_REMINDERS_DB`) prevent duplicate replies on Twitch webhook retries or Queue retries.

## Configuration & defaults

- **Feature toggle:** Managed in `/admin → Mention Replies` (**ON by default**, toggleable independently). Switching Mention Replies OFF pauses replies to incoming `@mentions` while preserving saved settings and allowing other features (such as Point Redemption or Follower Greeting) to keep running.
- **Core master kill switch:** Switching `/admin → Core` OFF pauses **all** MiChanBot Twitch features—including Mention Replies, chat listening, Emotes, Break Reminder, Point Redemption, Follower Greeting, and outbound chat delivery—while hiding the Features group in `/admin` and preserving each feature's own switch setting for when Core is turned back ON.
- **Diagnostic failure replies (optional, OFF by default):** Enable `/admin → Developer → Diagnostic Reply` (`TWITCH_CONFIG["diagnostic_reply"]`) to post a brief, secret-free explanation in chat whenever MiChanBot fails to generate or send a reply (deduplicated per message ID for 1 hour in D1 `twitch_message_dedup`, physically cleaned up daily within ~25 hours). Note that a **retryable** failure (such as temporary Gemini HTTP 429 or transient delivery/network error) may post a diagnostic notice before a later Queue retry succeeds and posts the normal reply.
- **Required Twitch permissions:** Broadcaster `channel:bot`; Bot `user:read:chat`, `user:write:chat`, `user:bot` (plus `user:read:emotes` for Emote Replies).
- **EventSub subscription:** `channel.chat.message` v1 (managed in `/admin → Mention Replies`).
- **Platform Instructions:** Editable in `/admin → Core` (stored in `TWITCH_CONFIG["instructions"]`, max **12,000 characters** including adapter context).

## Limitations & edge cases

- **Requires two separate Twitch accounts:** Streamer and Bot cannot be the same account (bot self-messages are dropped during normalization).
- **Replies are `@username` chat messages, not threaded Twitch replies:** Outbound messages prefix `@username ` rather than setting Twitch's `reply_parent_message_id`.
- **Removing `@botname` from a native Twitch Reply prevents triggering:** Triggering still requires `@<bot_login>` to appear in the message text.
- **Chat restrictions can drop bot replies:** If the bot is not modded (`/mod <bot_name>`), Twitch may drop messages due to AutoMod, blocked terms, slow mode, follower-only, or subscriber-only chat.
- **No vision or audio:** The bot only knows live/offline status and chat text.
- **Webhook signature window:** EventSub requests older than 10 minutes are rejected.

## Related docs

- [Platform Persona Architecture](../PLATFORM_PERSONA.md)
- [Identity Configuration](../IDENTITY_CONFIGURATION.md)
- [Language Detection (Brain)](https://github.com/michanbot19/michanbot-brain-public/blob/main/docs/features/language-detection.md)
