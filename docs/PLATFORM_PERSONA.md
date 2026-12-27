# Twitch-owned personality and platform instructions

The Twitch adapter owns its own stream-specific instructions. Brain owns the shared core character (`gemini:persona:core`) and Gemini API. **Do not place Twitch-specific rules or live-stream claims inside Brain's shared `gemini:persona:core` key.**

## Required configuration

Twitch-only instructions live in Workers KV, in a KV namespace that **only the Twitch Worker binds** (`TWITCH_CONFIG`), under the key **`instructions`**. Brain and other adapters cannot read it directly. KV values are readable and editable in `/admin → Core → Platform Instructions` or the Cloudflare dashboard (Storage & Databases → KV → namespace → `instructions`). They are never committed, never returned by an unauthenticated HTTP route, and never logged.

Create a local plaintext file (do not commit it) with only the **Twitch-specific** rules: Twitch chat and emote style, broadcaster facts, stream/screen awareness, and pronoun conventions. Do **not** repeat the shared character, safety, or language rules; those belong in Brain's core persona.

```sh
cd michanbot-twitch-public
# upload or replace
npx wrangler kv key put "instructions" --binding=TWITCH_CONFIG --path=twitch-instructions.txt --config wrangler.jsonc --remote
# read back what is deployed
npx wrangler kv key get "instructions" --binding=TWITCH_CONFIG --config wrangler.jsonc --remote --text
```

Changes take effect without a redeploy (KV is eventually consistent, so other edge locations may keep the old value for about 60 seconds).

A missing binding, missing `instructions` key, or blank value causes `GET /` to return `503 misconfigured`. There is **no silent default and no fallback to Brain's legacy `gemini:instructions` key**.

The adapter appends a short context block (bot login, streamer login, and one line saying whether Twitch reports the stream as `live`, `offline`, or `unknown`), plus — when **Emote Replies** is enabled and verified — a bounded list of Twitch-verified usable emotes from your `emotes` glossary (`TWITCH EMOTES YOU MAY USE IN YOUR REPLIES`, up to 40 entries, omitted gracefully if it would exceed Brain's 12,000-character limit). The base instructions + context block must stay within 12,000 characters.

### Optional channel emote meaning glossary (`emotes`)

To help the bot understand channel-specific Twitch emotes without guessing or inventing meanings for unknown emotes, store a JSON dictionary under key **`emotes`** in `TWITCH_CONFIG` (or manage entries in `/admin → Core → Emote Meanings`):

```json
{
  "sampleCheer": "Enthusiastically cheering with pom-poms; used to encourage, motivate, or celebrate someone's efforts.",
  "sampleLove": "Expressing affection with hearts; used to show love, appreciation, gratitude, or adoration."
}
```

```sh
cd michanbot-twitch-public
# upload or replace the emote glossary
npx wrangler kv key put "emotes" --binding=TWITCH_CONFIG --path=twitch-emotes.json --config wrangler.jsonc --remote
# read back the deployed emote glossary
npx wrangler kv key get "emotes" --binding=TWITCH_CONFIG --config wrangler.jsonc --remote --text
```

- When `emotes` is unset or `{}` (or when `MODULE_EMOTES="disabled"`): no emote meanings are attached, and the system works without it.
- When `emotes` is configured (with `MODULE_EMOTES="kv"`, the default): when a viewer message mentions the bot, `src/modules/emotes.ts` and `src/emotes/glossary.ts` match only the recognized emote tokens present in that message (or its reply parent) and attach their meanings as `supplementaryContext` / `contextEntries` on the queued message sent to Brain.
- Multiline emote meanings are normalized to single-line whitespace; unknown emotes are safely ignored.
- `GET /` validates account identity and `instructions` only (it does not read `emotes` KV); malformed `emotes` JSON is surfaced cleanly in `/admin → Core → Emote Meanings` with raw-JSON recovery.

### Emote replies (bot uses emotes in its own messages)

When **Emote Replies** (`emote_usage`) is on (the default), the bot may include emotes from the `emotes` glossary in its own chat replies and break reminders **only when Twitch confirms the bot account can actually send them in your channel**.

`src/emotes/usage.ts` does **not** assume the bot account follows or subscribes to the broadcaster. Instead, it verifies usability directly via Twitch's **`Get User Emotes`** API (`GET /helix/chat/emotes/user?user_id=<bot_id>&broadcaster_id=<broadcaster_id>`, paginated, requiring bot OAuth scope **`user:read:emotes`**) alongside `GET /helix/chat/emotes?broadcaster_id=<broadcaster_id>`:

- **Usable emotes** are whatever Twitch reports the bot account can send in your channel (such as Twitch global emotes, any channel emotes unlocked by the bot account, and channel **follower** emotes **only if the bot account actually follows your channel**), intersected with your `emotes` glossary. Follower emotes owned by other channels are ignored.
- **Fail-closed (no global-only fallback):** If the bot token lacks `user:read:emotes`, or if Twitch cannot be reached, **zero** emotes are offered to Brain and known glossary/channel emote codes are stripped before sending so Twitch never renders them as plain text.
- **Caching:** Verified results are cached for 1 hour in `TWITCH_CONFIG` under `emote_usage:catalog:v2:<broadcaster_id>:<bot_id>` (and 5 minutes in Worker memory). Loading `/admin` performs a live check (`forceRefresh`) so changes (such as authorizing `user:read:emotes` or having the bot follow the channel) appear immediately.

How it works:

1. Chat and reminder `platformInstructions` get a short **TWITCH EMOTES YOU MAY USE IN YOUR REPLIES** block listing the verified usable emotes and their meanings (up to 40). If that block would push the text past the 12,000-character limit, it is left out; chat is never blocked.
2. Before sending, the reply is cleaned up: usable emotes get a space on each side so Twitch renders them (`cute sampleLove!` → `cute sampleLove !`), letter case is fixed, and any unusable emote code (locked follower emotes when the bot isn't following, sub/Bits emotes the bot hasn't unlocked, or glossary entries not found on Twitch) is removed.
3. If `user:read:emotes` is missing, `/admin → Emotes` shows an authorization banner linking directly to `/oauth/start?feature=emotes` (with a **Copy Login URL** button for signing into the bot account in an Incognito window). If channel follower emotes are locked only because the bot doesn't follow your channel yet, `/admin` shows a gentle tip.

Switch Emotes on or off in **`/admin` → Emotes**. Emotes are grouped by Twitch tier/type (**Follower**, **Tier 1 Sub**, **Tier 2 Sub**, **Tier 3 Sub**, **Bits**, and **Custom / Other**) with two concise status badges once verified (such as **Following** + **Can send** or **Not Tier 1 Sub** + **Can't send**), sorted usable A→Z then not usable A→Z within each group. The switch is stored in `TWITCH_CONFIG` (`features.emotes` / `emote_usage`), and a missing key means **on**. `MODULE_EMOTES="disabled"` also turns Emotes off.

### Configurable break reminders (`reminders`)

Break Reminder is **ON by default** and managed in **`/admin` → Break Reminder**:

- **Enable/disable switch:** Stored in `TWITCH_CONFIG["features"]` (`{"reminders": {"enabled": true|false}}`). When switched off (or when Core is off), the minute cron skips immediately with zero Twitch API, D1, or Brain calls. `MODULE_REMINDERS="disabled"` in Wrangler vars acts as a deployment-level hard kill switch.
- **Configurable settings (`TWITCH_CONFIG["reminders"]`):**
  - `intervalMinutes`: whole minutes between reminders while live (`5`–`240`, default `30`).
  - `language`: `"English"`, `"Thai"`, or `"Japanese"` (default `"English"`, falling back to optional Wrangler var `REMINDER_LANGUAGE` when no KV config is saved).
  - `instructions`: editable instructions (`1`–`2000` characters). A persona-neutral default is provided and rotates built-in wellness themes (resting eyes, sipping water, stretching, posture). Customizing `instructions` replaces those built-in themes with your own guidance, and **Reset to Default** restores the default text anytime.

## Streamer identity and known facts

`instructions` should explicitly identify the broadcaster and contain only stable, verified profile facts you want the bot to know. For example, in your private `instructions` KV value:

> The streamer/channel owner is ExampleStreamer (@example_streamer), who uses they/them in English. The bot account (@example_bot) is a separate AI companion and never speaks on the broadcaster's behalf.

Treat this as private deployment content; do not hardcode an individual's profile in the shared Brain engine or commit personal facts to Git.

The Queue payload also carries `channelLogin`, which Brain can place near the viewer's message; this remains separate from `sourceChannelLogin` for Shared Chat participants.

For chat replies, the Twitch adapter calls Twitch's authenticated `helix/streams` lookup (using its bot token and client ID). When the API succeeds, the chat prompt says Twitch reports the stream as **live** or **offline**; when the API is unavailable, it says **unknown** without blocking the reply. Neither result conveys what is on screen or in the stream audio. This lookup runs in Twitch, **never Brain or Discord**.

If replies lack broadcaster facts, read the deployed key back with `kv key get` (above) or check **`/admin` → Core → Platform Instructions**.

## How Twitch and Brain coordinate

- Twitch verifies EventSub signatures, deduplicates messages in D1 (`TWITCH_REMINDERS_DB` / `twitch_message_dedup`), and publishes normalized messages to its own Cloudflare Queue (`REPLY_QUEUE` / legacy `MICHANBOT_QUEUE`).
- Twitch's Queue consumer (`src/queue/consumer.ts`) loads Twitch platform instructions and verified stream status locally, calls Brain's private `processTwitchMessage()` RPC over `BRAIN_SERVICE` (or legacy `MICHANBOT_BRAIN`), resolves optional broadcast-language continuations locally, delivers the returned reply to Twitch chat, and calls `finalizeTwitchDelivery()` to commit or release viewer language-adaptation state. No reverse Brain → Twitch Service Binding is needed.
- *(Legacy transitional cutovers only: the adapter still retains private `getContextEntries()`, `getBrainInstructions()`, `getViewerBroadcastLanguage()`, and `deliverReply()` RPCs for existing Brain-owned Queue deployments until cutover completes.)*
- When enabled in `/admin → Break Reminder`, break reminders pass `platformInstructions` and `contextEntries` with their private Brain `generateText()` call, using the configured KV language and instructions (falling back to `REMINDER_LANGUAGE` / `"English"` and the built-in default instructions when unset).
- Ordinary Twitch chat queries the Twitch API for verified `live` or `offline` status; errors yield `unknown` without blocking generation. Reminders retain their verified-live gate.
