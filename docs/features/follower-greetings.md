# Follower Greetings

> Back to [MiChanBot Twitch README](../../README.md)

Optionally welcomes new followers in chat in your bot's character. **OFF by default** so nothing posts until you explicitly enable and configure it.

## How it works

1. **Opt-in activation:** Turning ON `/admin → Follower Greeting` creates Twitch's `channel.follow` v2 EventSub subscription.
2. **Immediate off-switch:** Turning it **OFF** in `/admin` saves the flag **and deletes the `channel.follow` EventSub subscription on Twitch** (`unsubscribeOnDisable: true`), so follow events stop reaching the Worker immediately instead of waiting for KV cache expiry.
3. **Customizable prompts:** Supports a single prompt or up to **20 weighted prompt variants** (`1–1,000` characters each), falling back to a built-in warm welcome prompt if unset.
4. **Deduplication:** Keyed by `follow:<user_id>:<followed_at>`, so Twitch webhook retries never double-greet, while a viewer who unfollows and re-follows later gets a new timestamp and can be greeted again.
5. **Language:** Because follow events carry no viewer text, Brain uses the viewer's own prior history, optional Language Adaptation (`broadcaster_language` hint + one-time bridge intro), or `DEFAULT_LANGUAGE`—never other chatters' messages.

## Configuration & defaults

- **Default state:** **OFF** (`enabledByDefault: false`).
- **Required Twitch permissions & role:**
  - Bot account **must be a moderator** in your channel (`/mod <bot_name>`).
  - Bot OAuth scope: `moderator:read:followers`.
- **EventSub subscription:** `channel.follow` v2 (with `moderator_user_id = botId`).
- **Storage:** `TWITCH_CONFIG["follows"]`, up to **20 weighted prompts** (`1–1,000` characters each).

## Limitations & edge cases

- **Bot must stay modded:** Unmodding the bot causes Twitch to revoke or fail `channel.follow` events.
- **Follow-bot / raid bursts hit rate limits:** Follow greetings share the same per-channel rate limit and Gemini quota as chat; sudden follow spikes will be throttled and dropped rather than queued indefinitely.
- **Unfollow + re-follow repeats greeting:** Because deduplication includes `followed_at`, someone repeatedly unfollowing and re-following can trigger multiple greetings (bounded only by per-user rate limits).
- **No viewer text for language detection:** New followers who have never chatted before will be greeted in your `DEFAULT_LANGUAGE` (or their public Twitch `broadcaster_language` if Language Adaptation is enabled).
- **Broadcaster and bot self-follows are ignored**, and follow events are not written to `chat_messages` memory.

## Related docs

- [Setup Step 4 — Customize in `/admin`](../setup/04-eventsub-and-admin.md)
- [Language Detection (Brain)](https://github.com/michanbot19/michanbot-brain-public/blob/main/docs/features/language-detection.md)
