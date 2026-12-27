# MiChanBot Twitch

A cloud-hosted AI chat companion for your Twitch channel, powered by Cloudflare Workers and **[MiChanBot Brain](https://github.com/michanbot19/michanbot-brain-public)**.

> **Required companion:** `michanbot-twitch` requires **[michanbot-brain-public](https://github.com/michanbot19/michanbot-brain-public)** to work. Set up `michanbot-brain-public` first, then come back here to connect it to your Twitch channel.

---

## What it does

- **[Chat replies](docs/features/chat-replies.md) (ON by default):** Replies in character when viewers `@mention` your bot or reply directly to its messages, using recent chat context without spamming unprompted—with its own `/admin → Mention Replies` switch plus a global `/admin → Core` master kill switch.
- **[Channel Points](docs/features/channel-points.md) & [follower greetings](docs/features/follower-greetings.md) (optional):** Lists your channel's custom Channel Points rewards directly from Twitch in `/admin → Point Redemption`, reacts in character to configured rewards (including 1-click rewards), and can greet new followers.
- **[Gentle stream break reminders](docs/features/break-reminders.md) (ON by default):** Posts periodic reminders while your stream is live, with configurable interval (5–240 min, default 30), language (`English`, `Thai`, or `Japanese`, default `English`), and custom instructions in `/admin → Break Reminder` — pausing automatically when offline.
- **[Emote understanding & Emote Replies](docs/features/emotes.md) (ON by default):** Lists all of your Twitch channel's emotes in `/admin → Emotes` so you can add meanings for the bot to understand and naturally include emotes that Twitch confirms the bot account can actually send in your channel (via `user:read:emotes`, without assuming the bot follows your channel).
- **[Built-in browser setup & settings UI](docs/features/setup-and-admin.md):** Includes a one-time `/setup` wizard and an `/admin` dashboard organized into **Core**, **Features** (Mention Replies, Emotes, Break Reminder, Point Redemption, Follower Greeting — hidden when Core is off), and **Developer** (Diagnostic Reply toggle and Experimental section).
- **100% cloud-hosted:** Runs on Cloudflare Workers with no local computer required.

## How it works

```mermaid
flowchart LR
    Twitch["Twitch<br/>Chat & Channel Events"]

    subgraph Cloudflare["Your Cloudflare Account (Free Plan)"]
        Adapter["michanbot-twitch (this repo)<br/>Twitch Adapter & Queue<br/>/setup & /admin UI"]
        Brain["michanbot-brain<br/>Private AI Engine<br/>Persona & 24h Memory"]
        Adapter <-->|"One-way RPC<br/>(events, context & reply)"| Brain
    end

    Gemini["Google Gemini<br/>Primary & Backup<br/>AI Models"]

    Twitch -->|"Mentions, rewards,<br/>follows"| Adapter
    Adapter -->|"Chat replies &<br/>break reminders"| Twitch
    Brain <-->|"Generate<br/>reply"| Gemini

    style Adapter stroke-width:3px
```

Both Workers live in the same Cloudflare account: **`michanbot-twitch`** connects to Twitch, owns its Cloudflare Queue (both producer and consumer), and hosts your `/setup` and `/admin` pages, while **[michanbot-brain-public](https://github.com/michanbot19/michanbot-brain-public)** stays standalone and private inside Cloudflare to manage your bot's personality, short-term chat memory, and Gemini requests—receiving one-way RPC calls from `michanbot-twitch` with no reverse binding required.

## Why it's built this way

1. **Privacy-minded by design** — `michanbot-twitch` itself does not persist chat text and discards `channel:bot`-only streamer tokens immediately after verifying your channel (storing only a read-only `channel:read:redemptions` token when you authorize Point Redemption so `/admin` can list your custom rewards). Eligible ordinary chat messages are forwarded to your `michanbot-brain` Worker (which stores short-term D1 memory when `MODULE_MEMORY="d1"`). See [PRIVACY.md](PRIVACY.md).
2. **Low-cost & free-tier-capable** — Designed to fit within Cloudflare's Workers Free plan (including ~3,300 chat messages/day on Free Queues) and Google Gemini's unpaid or low-cost paid API tiers, subject to provider eligibility, regional billing rules (e.g. EEA/Switzerland/UK require Paid Gemini API services), and usage quotas.
3. **Friendly over smart** — Designed to bring cozy, welcoming vibes to your stream community rather than act like a search engine.

## Good to know

- **AI-driven implementation:** I only maintain the overall development direction and architecture. The detailed implementation is mainly driven by AI—correctness and security aren't guaranteed, so please review and use it at your own risk.
- **Requires `michanbot-brain`:** Both Workers must be deployed in the same Cloudflare account. Optional extensions (`michanbot-discord-public`, `michanbot-monitor-public`) are completely optional and not required.
- **No stream vision or audio:** The bot only knows whether your stream is live or offline—it cannot see your screen or hear stream audio.
- **Best-effort language detection:** The bot tries to guess the reply language from the message itself, recent chat, and channel info—which isn't always perfect. When unsure, it may fall back to your default language or answer in multiple languages. See [Language Detection](https://github.com/michanbot19/michanbot-brain-public/blob/main/docs/features/language-detection.md) for details.
- **Only Twitch-verified usable emotes in bot replies:** Twitch's `Get User Emotes` API (`user:read:emotes`) confirms which emotes the bot account can actually send in your channel (global emotes, unlocked emotes, and channel follower emotes **only if the bot follows your channel**). If `user:read:emotes` isn't granted or Twitch can't be reached, the bot fails closed and uses zero emotes rather than printing broken emote codes.
- **Provider eligibility & quotas:** Under Google's Gemini API Additional Terms of Service, operators must be **18+**, the API **cannot** be used in channels or services directed towards or likely to be accessed by individuals under 18, and **Paid Services** are required when serving users in the EEA, Switzerland, or the UK (see [PRIVACY.md](PRIVACY.md)). Busy chats can also exceed Cloudflare's free Queue allowance (~3,300 messages/day) or Gemini's free-tier quotas.

---

## Setup

Choose **one** deployment workflow (do not mix them on the same repository):

### Option A: Browser-based setup *(no terminal or coding tools needed — ~1 hour after Brain)*

Creates your own **private** GitHub repository containing your non-secret `wrangler.jsonc`, deploys via Cloudflare Workers Builds, and connects Twitch through the built-in `/setup` browser wizard:

1. **[Step 1 — Accounts & Twitch App](docs/setup/01-prerequisites.md)** *(~15–20 min)*
2. **[Step 2 — Create Storage & Settings in Cloudflare](docs/setup/02-cloudflare-resources.md)** *(~10–15 min)*
3. **[Step 3 — Deploy & Run the Built-In `/setup` Wizard](docs/setup/03-deploy-and-oauth.md)** *(~15–20 min)*
4. **[Step 4 — Customize in `/admin` & Test in Twitch Chat](docs/setup/04-eventsub-and-admin.md)** *(~10–15 min)*

> **Using an AI assistant?** You can also open your favorite AI coding tool and ask:
> *"Help me set up this bot for my Twitch channel. First make sure `michanbot-brain-public` is set up, then follow `docs/setup/01-prerequisites.md`."*

### Option B: CLI-based setup *(Wrangler CLI for developers)*

Clones the repository locally, keeps your `wrangler.jsonc` **git-ignored** (`npm run setup`), and deploys with `npm run deploy` (supporting either the `/setup` wizard or full manual CLI/EventSub setup). See the **[Developer / CLI Setup Guide](docs/SETUP_GUIDE.md)**.

---

## Links

- **[MiChanBot Brain](https://github.com/michanbot19/michanbot-brain-public)** — Required AI backend (set this up first)
- **Optional extensions:** [MiChanBot Discord](https://github.com/michanbot19/michanbot-discord-public) (Discord `@mention` replies) · [MiChanBot Monitor](https://github.com/michanbot19/michanbot-monitor-public) (automated health monitoring & alerts)
- [Feature requests & contributing](CONTRIBUTING.md) · [Code of Conduct](CODE_OF_CONDUCT.md)
- [Privacy policy](PRIVACY.md) · [Security policy](SECURITY.md) · [MIT License](LICENSE)

<details>
<summary>Technical documentation (for developers)</summary>

- [Full CLI & Manual Setup Guide](docs/SETUP_GUIDE.md)
- [Fork Setup Reference](docs/FORK_SETUP.md)
- [Identity Configuration](docs/IDENTITY_CONFIGURATION.md)
- [Platform Persona Architecture](docs/PLATFORM_PERSONA.md)
- [Module Architecture](docs/MODULES.md)

</details>
