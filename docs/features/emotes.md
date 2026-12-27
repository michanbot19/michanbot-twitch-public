# Emote Understanding & Emote Replies

> Back to [MiChanBot Twitch README](../../README.md)

Helps your bot understand what your channel's custom emotes mean in chat, and lets it include Twitch-verified usable emotes naturally in its own replies.

## How it works

### 1. Emote Understanding (Glossary) & Channel Emote Listing
- Managed in its own `/admin → Emotes` tab (**ON by default**, toggleable on its own or paused by the `/admin → Core` master kill switch, and globally disabled if `MODULE_EMOTES="disabled"`).
- When turned ON, `/admin → Emotes` automatically fetches and lists **all custom emotes from the streamer's Twitch channel** grouped into labeled sections by Twitch emote type and subscriber tier (**Follower**, **Tier 1 Sub**, **Tier 2 Sub**, **Tier 3 Sub**, **Bits**, and **Custom / Other** — hiding empty sections, with usable emotes sorted first A→Z inside each section). Each uniform tier displays two concise section badges—access status plus sendability (for example **Following** + **Can send**, or **Not Tier 1 Sub** + **Can't send**)—while mixed groups and **Custom / Other** show per-emote badges (**Can send** / **Can't send**). Channel emotes without a saved meaning display a placeholder (*"Add a meaning for this emote to allow the bot to understand and use this emote."*) and are safely omitted from KV until you fill them in.
- You can also add global or third-party emotes (shown under **Custom / Other** and stored alongside channel emote meanings in `TWITCH_CONFIG["emotes"]`).
- When a viewer mentions the bot or redeems a reward, `michanbot-twitch` performs **exact whole-token matching** against the message and reply parent, attaching only the matched meanings as supplementary context for Brain.
- Matched custom emote codes are stripped from language-detection text so custom channel emotes are not mistaken for English words.
- Unlisted emotes are never guessed from their names.

### 2. Emote Replies (Bot Using Emotes)
- Controlled by the same `/admin → Emotes` switch (**ON by default**, also subject to the Core master kill switch and `MODULE_EMOTES="disabled"`).
- Verifies which emotes the bot account can actually send in your channel via Twitch's **Get User Emotes** API (`GET /helix/chat/emotes/user?user_id=<bot>&broadcaster_id=<broadcaster>`), requiring bot scope `user:read:emotes`, intersected with your saved meanings.
- **Fail-closed safety:** Never assumes the bot follows or subscribes to your channel. If `user:read:emotes` is missing or Twitch cannot be reached, zero emotes are offered to Gemini (and known unusable channel emotes are still stripped).
- **Caching:** Verified catalog is cached **5 minutes** in Worker memory and **1 hour** in KV (paginates up to 15 pages).
- **Prompt & delivery safety:**
  - Passes up to **40 usable emotes** (meanings truncated to 160 characters) to Gemini.
  - Before posting to Twitch chat (for both replies and break reminders), an outgoing filter removes known restricted/unusable emote codes, fixes case on allowed emotes (4+ characters), and pads spaces around allowed emotes (even before punctuation) so Twitch renders them cleanly.

## Configuration & defaults

| Setting | Default / Limit | Description |
| --- | --- | --- |
| Emotes switch (`TWITCH_CONFIG["features"].emotes`) | **ON** by default | Toggle in `/admin → Emotes` (also paused when Core is OFF or `MODULE_EMOTES="disabled"`) |
| Emote glossary (`TWITCH_CONFIG["emotes"]`) | Empty; max **500 entries** in `/admin` | Codes: `2–64` `[A-Za-z0-9_]` chars; meanings: up to **500 chars** (blank channel emotes are omitted on save) |
| Usable emotes in prompt | Max **40** | Prevents emote list from crowding out instructions |
| Required bot scope | `user:read:emotes` | Requested automatically during bot OAuth (stored in `TWITCH_TOKENS` or legacy `MICHANBOT_TOKENS` KV) |

## Limitations & edge cases

- **Only Twitch-verified usable emotes can be sent by the bot:**
  - Channel **follower emotes** only become usable if the **bot account actually follows your channel**.
  - **Subscriber-only channel emotes** cannot be used unless the bot account holds a subscription.
- **No third-party emote verification (BTTV / 7TV / FFZ):** Third-party emotes are not returned by Twitch's API. They can still be *understood* if added to the glossary (provided their code matches `[A-Za-z0-9_]{2,64}`), but the bot will not include them in Emote Replies.
- **Punctuation-based emote codes are not supported:** Codes with special characters like `:)` or `cat-jam` do not match `[A-Za-z0-9_]{2,64}`.
- **Up to 1-hour cache delay:** Newly added channel emotes or newly followed status can take up to 1 hour to appear (until KV cache expires or the catalog is refreshed in `/admin`).
- **Pagination & prompt caps:** Very large bot emote libraries cap at 15 API pages, and at most 40 usable glossary emotes are shown to Gemini per reply.
- **Dropped if instructions near 12,000 chars:** The usable-emote prompt block is best-effort and omitted if it would push composed platform instructions past Brain's 12,000-character limit.
- **Empty-reply fallback:** If stripping restricted emote codes would leave an empty message, the original text is preserved rather than sending nothing.

## Related docs

- [Platform Persona Architecture](../PLATFORM_PERSONA.md)
- [Setup Step 4 — Customize in `/admin`](../setup/04-eventsub-and-admin.md)
