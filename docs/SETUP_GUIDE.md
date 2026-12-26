# End-to-End CLI Setup Guide (Twitch + Cloudflare)

> **CLI-based deployment workflow (Wrangler CLI).** This guide deploys from a local clone using a **git-ignored** `wrangler.jsonc` (`npm run setup` / `npm run deploy:check` / `npm run deploy`).
>
> **Prefer a browser-only setup (no terminal needed)?** Follow the browser workflow starting at **[docs/setup/01-prerequisites.md](setup/01-prerequisites.md)**, which stores non-secret `wrangler.jsonc` inside your own **private** GitHub repository for Cloudflare Workers Builds. Choose one workflow and do not mix them on the same checkout.
>
> *(If you keep a separate fork config alongside another `wrangler.jsonc`, you can substitute `wrangler.fork.jsonc` and the `*:fork` commands from [docs/FORK_SETUP.md](FORK_SETUP.md).)*

---

## Quick Navigation

- **Option A — CLI Deploy + `/setup` Wizard (Recommended):** Complete the shared Twitch account & Developer Console prerequisites ([Accounts Overview](#accounts-overview--which-account-performs-each-step), [Part 2.1](#21-prepare-the-bot-account), [Part 2.2](#22-enable-2fa--register-the-twitch-developer-application), [Part 2.4](#24-generate-an-eventsub-signing-secret)) and Cloudflare provisioning ([Part 3.1](#31-clone--create-twitch-cloudflare-resources-reuse-brains-queue), [Part 3.3](#33-generate-and-fill-wranglerjsonc)), then follow **[Option A](#option-a-cli-deploy--built-in-self-destructing-setup-wizard-setup--easiest-cli-flow)**. *(Skips manual numeric ID lookup in [2.3](#23-look-up-exact-numeric-user-ids-using-official-twitch-helix-api), manual KV instructions in [3.4](#34-upload-required-twitch_config-kv-instructions), manual OAuth routes in [Part 4](#part-4-built-in-oauth-authorization-zero-temporary-hack-apis), and manual EventSub `curl` calls in [Part 5](#part-5-register-twitch-eventsub-webhook-subscriptions).)*
- **Option B — Full CLI / Manual Walkthrough:** Follow **[Option B](#option-b-full-cli--manual-walkthrough)** sequentially from [Accounts Overview](#accounts-overview--which-account-performs-each-step) through Parts 1–6.
- **After initial setup:** Manage accounts, instructions, emotes, Channel Points, follower greetings, and break reminders in **[Ongoing Settings UI (`/admin`)](#ongoing-settings-ui-admin)**.

---

## Option A: CLI Deploy + Built-In Self-Destructing Setup Wizard (`/setup`) — Easiest CLI Flow

If you prefer deploying via Wrangler CLI without running manual `curl` commands, looking up numeric Twitch user IDs, or running `wrangler kv key put` manually, `michanbot-twitch` includes a **built-in, self-destructing browser wizard at `/setup`**.

**Prerequisites before opening `/setup`:**
- **Bootstrap `michanbot-brain`:** Run `npm run deploy:bootstrap` in [michanbot-brain-public](https://github.com/michanbot19/michanbot-brain-public) first.
- **Complete Twitch accounts & Developer Console prerequisites:**
  - Review [Accounts Overview](#accounts-overview--which-account-performs-each-step) and prepare your dedicated Bot Account ([Part 2.1](#21-prepare-the-bot-account)).
  - Enable 2FA on the app-owner account and register a **`Confidential`** (`Chat Bot`) Twitch Developer Application in Twitch Developer Console ([Part 2.2](#22-enable-2fa--register-the-twitch-developer-application)) to obtain **`TWITCH_CLIENT_ID`** and **`TWITCH_CLIENT_SECRET`**. *(If you register the Twitch app before deploying your Worker, enter `http://localhost` temporarily as the OAuth Redirect URL and replace it with the exact callback URL shown in `/setup` Step 1—or register the app right after `npm run deploy` prints your live Worker URL.)*
  - Generate your EventSub signing secret **`TWITCH_EVENTSUB_SECRET`** ([Part 2.4](#24-generate-an-eventsub-signing-secret)).
  - **Skip [Part 2.3](#23-look-up-exact-numeric-user-ids-using-official-twitch-helix-api)** — `/setup` looks up numeric Twitch user IDs automatically.
- **Provision Cloudflare resources & deploy both Workers:**
  - Clone this repo (`git clone https://github.com/michanbot19/michanbot-twitch-public.git && cd michanbot-twitch-public`) and create Twitch's two KV namespaces + one D1 database ([Part 3.1](#31-clone--create-twitch-cloudflare-resources-reuse-brains-queue)).
  - Run `npm run setup` and fill in your Worker name, Brain service, shared Queue name, KV IDs, and D1 UUID in `wrangler.jsonc` ([Part 3.3](#33-generate-and-fill-wranglerjsonc)), **leaving** the five commented optional `TWITCH_BROADCASTER_*`/`TWITCH_BOT_*`/`TWITCH_REDIRECT_URI` lines omitted so `/setup` owns them in KV.
  - Run `npm run deploy` here, and then run `npm run deploy` in `michanbot-brain` to activate Brain's full configuration (`MICHANBOT_TWITCH`, Queue consumer, and daily Cron).

1. **Arm `/setup` with a one-time passphrase:** In **Cloudflare Dashboard → Workers & Pages → your Worker → Settings → Variables and Secrets** (or via `npx wrangler secret put SETUP_TOKEN --config wrangler.jsonc`), add a **Secret** named `SETUP_TOKEN` (at least 16 characters — invent any strong passphrase).
   - Without `SETUP_TOKEN`, `/setup` always returns **HTTP `404 Not Found`**.
2. **Add your three Twitch Secrets in Cloudflare Dashboard** (or via `wrangler secret put ... --config wrangler.jsonc`): `TWITCH_CLIENT_ID` and `TWITCH_CLIENT_SECRET` (from your Twitch Developer Console app in [Part 2.2](#22-enable-2fa--register-the-twitch-developer-application)) and `TWITCH_EVENTSUB_SECRET` (10–100 ASCII chars, from [Part 2.4](#24-generate-an-eventsub-signing-secret)).
3. **Open `https://<your-twitch-worker-host>/setup`** and enter your `SETUP_TOKEN`.
4. **Follow Steps 1–6 in the browser:**
   - Copy your exact **OAuth Redirect URL** (`https://<your-host>/oauth/callback`) into your Twitch App in [Twitch Developer Console](https://dev.twitch.tv/console/apps) → **Manage** (`Confidential` app, `Chat Bot` category — see [Part 2.2](#22-enable-2fa--register-the-twitch-developer-application)), click **Add**, and click **Save** (replacing `http://localhost` if you used a placeholder).
   - Type your **Main Streamer** and **Bot** Twitch usernames — the wizard resolves both numeric user IDs via Twitch Helix automatically and saves them to `TWITCH_CONFIG` KV. *(Make sure your **Bot** username matches `vars.BOT_LOGIN` in `michanbot-brain`'s `wrangler.jsonc`; `/setup` does not edit Brain's config.)*
   - Paste or load starter **Twitch Chat Instructions** (saved directly to `TWITCH_CONFIG` KV).
   - Click the guided **Bot Account OAuth** (in an Incognito window) and **Main Streamer Account OAuth** buttons.
   - Click **Register EventSub Webhooks** (1-click registration + live `"enabled"` check, no `curl`).
   - Click **Complete Setup & Destroy This Page** — verifies accounts, instructions, Bot OAuth, Broadcaster `channel:bot` grant, and an active `channel.chat.message` EventSub subscription, then latches `setup_completed = '1'` in D1 (`twitch_setup_state`) so `/setup` **immediately returns HTTP `404 Not Found` globally**.
5. *(Optional hygiene)* Delete `SETUP_TOKEN` from Cloudflare Dashboard → Settings → Variables and Secrets afterward.

> **Re-opening `/setup` later (if ever needed):** Because the self-destruct latch is stored in D1, `/setup` stays `404` even if `SETUP_TOKEN` is still set. To intentionally re-open it later, set a new `SETUP_TOKEN` and run:
> ```sh
> npx wrangler d1 execute TWITCH_REMINDERS_DB --remote --config wrangler.jsonc \
>   --command "DELETE FROM twitch_setup_state WHERE state_key = 'setup_completed'"
> ```

---

## Ongoing Settings UI (`/admin`)

Unlike `/setup` (which self-destructs after initial onboarding), `michanbot-twitch` includes a minimal sidebar-driven browser UI at **`/admin`** built around **individual features**:

- **Core** *(master kill switch ON by default)*:
  - Switching **Core** OFF pauses **all** MiChanBot Twitch features and hides the **Features** group in the sidebar while preserving individual switches and saved settings (Core and Developer remain accessible).
  - **Twitch Accounts**: Displays connected Twitch profile avatars, per-account OAuth login buttons, a configuration-ownership badge (**Controlled by Wrangler env** vs **Editable in KV**), and username editing (stored in `TWITCH_CONFIG` KV when Wrangler `vars` do not override identity).
  - **Platform Instructions** (`instructions`): Edit Twitch-specific persona instructions with a live 12,000-character budget counter.
- **Features** *(shown when Core is ON)*:
  - **Mention Replies** *(ON by default)*: Toggle replies to incoming `@mentions` and native Twitch replies independently, and manage `channel.chat.message` EventSub permissions.
  - **Emotes** *(ON by default)*: Automatically lists all custom emotes from the streamer's channel so you can add meanings, verifies usable emotes via Twitch's `Get User Emotes` API (`user:read:emotes`, failing closed with zero emotes if missing and showing an **Authorize Bot** + **Copy Login URL** banner), and lets you add or edit custom/global emote meanings.
  - **Break Reminder** *(ON by default)*:
    - Periodic live stream break reminders without any EventSub webhook setup. When switched OFF (or when Core is OFF), reminder checks skip immediately with zero Twitch stream/chat, D1, or Brain calls (note that periodic hourly OAuth token validation still runs independently on the minute cron while tokens remain stored).
    - Configure the **interval** (5–240 minutes, default 30), **output language** (`English`, `Thai`, or `Japanese`, default `English`), and **custom instructions** (a persona-neutral default is built in with a **Reset to Default** button; editing it replaces the default rotating wellness themes with your own guidance).
    - Setting `MODULE_REMINDERS: "disabled"` in Wrangler vars acts as a deployment-level hard kill switch.
  - **Point Redemption** *(OFF by default)*:
    - Enabling the switch automatically registers the `channel.channel_points_custom_reward_redemption.add` EventSub webhook — and if Twitch permission is missing, opens a focused setup popup asking only for `channel:read:redemptions`. Temporarily turning Point Redemption OFF retains `broadcaster_redemptions_oauth` in KV so re-enabling does not force reauthorization (changing the configured broadcaster account or revoking access on Twitch removes it automatically).
    - Configure single or weighted reply prompts (with percentage splits) per reward. Per-reward `language` (default `"auto"`) and `enabled` (default `true`) flags are preserved in KV on save and can be customized by editing the raw `redemptions` KV JSON directly if needed.
  - **Follower Greeting** *(OFF by default)*:
    - Enabling the switch registers the `channel.follow` (v2) EventSub webhook using the **bot account** — if permission is missing, a focused popup asks the bot only for `moderator:read:followers`.
    - The bot must be a **moderator** in your channel (type `/mod <bot_name>` in chat) — Twitch requires this for follow events.
    - Each new follower gets an individual AI greeting from Brain in your bot's persona, guided by single or weighted prompts (a sensible default prompt is used when none is saved). Brain's normal rate limits still apply.
    - **Kill switch:** the feature is OFF until you explicitly switch it ON. Switching it OFF saves the OFF flag first (events are dropped immediately where the flag is visible) and then deletes the `channel.follow` subscription on Twitch, so no follow events reach the Worker at all. If Twitch cleanup fails, greetings still stay off and the UI shows an error — switch ON and OFF again to retry.
- **Developer** *(separated below a divider; stays visible when Core is OFF)*:
  - **Debug — Diagnostic Reply** *(OFF by default)*: Single ON/OFF toggle (`TWITCH_CONFIG["diagnostic_reply"]`). When enabled (and Core is ON), if MiChanBot fails to generate or send a reply, it posts a brief, secret-free diagnostic message in Twitch chat explaining why it failed (deduplicated per message ID for 1 hour in D1 `twitch_message_dedup`, cleaned daily within ~25 hours). A **retryable** failure (such as temporary Gemini HTTP 429 or transient delivery error) may post a diagnostic message before a subsequent Queue retry succeeds and posts the normal reply.
  - **Experimental**: Reserved for upcoming preview features.

**How to enable `/admin`:**
1. In **Cloudflare Dashboard → Workers & Pages → your Worker → Settings → Variables and Secrets** (or via `npx wrangler secret put ADMIN_TOKEN --config wrangler.jsonc`), add a **Secret** named `ADMIN_TOKEN` with at least **16 characters**.
   - Without `ADMIN_TOKEN`, `/admin` and `/admin/api/*` always return **HTTP `404 Not Found`** with zero KV reads.
2. Open `https://<your-twitch-worker-host>/admin` and unlock with your `ADMIN_TOKEN` (uses an HMAC-signed `HttpOnly`, `SameSite=Lax`, `Secure` session cookie and CSRF protection).
3. Save changes directly to `TWITCH_CONFIG` KV (changes take effect without redeploy; KV propagates globally in ~60 seconds). Remove `ADMIN_TOKEN` anytime to disable `/admin` immediately.

---

## Option B: Full CLI / Manual Walkthrough

## Accounts Overview — Which Account Performs Each Step?

Two separate Twitch accounts are required. **Pay close attention to the Target Account badge on every Twitch step** — signing into the wrong account is the most common setup mistake (the Worker safely rejects wrong-account OAuth with HTTP `403`).

| Account | Role | Where You Use It |
| --- | --- | --- |
| **Main Streamer Account** (Broadcaster) | Channel where chat messages and Channel Points redemptions happen | 1. Registering the Twitch Developer Application (recommended owner)<br>2. One-time OAuth at `/oauth/broadcaster/start` (`channel:bot`, `channel:read:redemptions`)<br>3. `/mod <bot_login>` in channel chat (recommended for chat; **required** for Follower Greeting) |
| **Bot Account** | Dedicated Twitch account that posts AI replies in chat | 1. One-time OAuth at `/oauth/start` (`user:read:chat`, `user:write:chat`, `user:bot`, `user:read:emotes`) in a **separate / incognito browser window**<br>2. Optional `/oauth/start?feature=follows` (`moderator:read:followers`) if enabling Follower Greeting<br>3. Optional: follow the Main Streamer's channel on Twitch if you want the bot to use channel follower emotes |
| **Cloudflare Account** | Hosts `michanbot-brain`, `michanbot-twitch`, Queue, KV, and D1 | All `wrangler` commands, secrets, KV uploads, and Worker deploys |

---

## Prerequisites

- **Node.js 24** and `npm`
- **Cloudflare account** (`https://dash.cloudflare.com`) — Workers, KV, D1, and Queues (up to 10,000 operations/day) are available on the **Workers Free** plan, or upgrade to **Workers Paid** for higher limits.
- **Two Twitch accounts**: your **Main Streamer Account** and a separate **Bot Account** (both with verified email addresses; the Bot Account must not be banned from the Main Streamer's channel).
- **A companion `michanbot-brain` checkout** (and a Google Gemini API key) — see `michanbot-brain`'s `docs/SETUP_GUIDE.md`.
- `curl`, `jq` (optional, for pretty-printing JSON), and `openssl` (for generating a random EventSub secret).

---

## Part 1: Cloudflare Account & Worker Hostname Planning

You need your Worker's exact public HTTPS hostname before finishing Twitch Developer Console registration (because Twitch requires the exact OAuth Redirect URL).

1. **Target: Cloudflare Account**
   Sign in to `https://dash.cloudflare.com`.
2. In the left sidebar, open **Workers & Pages → Overview**.
   - If you have never deployed a Worker on this account, claim your `*.workers.dev` subdomain when prompted (for example `your-subdomain.workers.dev`).
3. Choose unique Worker names for your own deployment:
   - Brain Worker name: e.g. `my-bot-brain`
   - Twitch Worker name: e.g. `my-bot-twitch`
   - Your Twitch Worker URL will be:
     `https://<your-twitch-worker-name>.<your-subdomain>.workers.dev`
   - Your exact OAuth callback URL (`TWITCH_REDIRECT_URI`) will be:
     `https://<your-twitch-worker-name>.<your-subdomain>.workers.dev/oauth/callback`
   - Your exact EventSub webhook URL will be:
     `https://<your-twitch-worker-name>.<your-subdomain>.workers.dev/twitch`
4. Authenticate Wrangler locally:
   ```sh
   npx wrangler login
   npx wrangler whoami
   ```
   Confirm the printed Account Name and Account ID match the Cloudflare account you intend to deploy to.

---

## Part 2: Twitch Platform Setup (App, Client ID/Secret, Numeric User IDs)

> **Following [Option A (`/setup` wizard)](#option-a-cli-deploy--built-in-self-destructing-setup-wizard-setup--easiest-cli-flow)?** Complete **[2.1](#21-prepare-the-bot-account)**, **[2.2](#22-enable-2fa--register-the-twitch-developer-application)**, and **[2.4](#24-generate-an-eventsub-signing-secret)**, **skip [2.3](#23-look-up-exact-numeric-user-ids-using-official-twitch-helix-api)** (the `/setup` wizard looks up numeric Twitch user IDs automatically), then return to **[Option A](#option-a-cli-deploy--built-in-self-destructing-setup-wizard-setup--easiest-cli-flow)**.

### 2.1 Prepare the Bot Account

- **Target: Bot Account**
  1. Create or sign into your dedicated bot account on `https://www.twitch.tv`.
  2. Open **Settings → Security and Privacy** and confirm the account's **email address is verified** (Twitch blocks unverified accounts from chatting or authorizing some scopes).
  3. Sign out of the Bot Account in your regular browser (or keep it in a separate browser profile / incognito window) so you don't mix it with your Main Streamer Account.

### 2.2 Enable 2FA & Register the Twitch Developer Application

- **Target: Main Streamer Account** *(recommended app owner; any Twitch account with verified email + 2FA can own the app)*
  1. Sign in to `https://www.twitch.tv` as the **Main Streamer Account**.
  2. Verify your email address and enable **Two-Factor Authentication (2FA)** under **Settings → Security and Privacy → Security**. Twitch blocks registering Developer Applications without 2FA.
  3. Open the Twitch Developer Console: `https://dev.twitch.tv/console/apps`.
     *(If you just enabled 2FA, refresh the console page so it picks up the change.)*
  4. Click **Register Your Application** and fill in every field carefully:
     - **Name:** A unique name across all Twitch apps (e.g. `my-channel-ai-bot`). This name appears on the Twitch OAuth consent screen and under **Connections → Other Connections**.
     - **OAuth Redirect URLs:** Enter your exact Worker callback URL from Part 1 (or from `npm run deploy` output):
       ```text
       https://<your-twitch-worker-name>.<your-subdomain>.workers.dev/oauth/callback
       ```
       Click **Add** after pasting it. It must match `TWITCH_REDIRECT_URI` character-for-character (including `https://` and no trailing slash).
       *(For Option B you do **not** need `http://localhost` or any temporary redirect server. If you jumped here from **[Option A (`/setup` wizard)](#option-a-cli-deploy--built-in-self-destructing-setup-wizard-setup--easiest-cli-flow)** before deploying your Worker, you may enter `http://localhost` temporarily and replace it with the exact callback URL shown in `/setup` Step 1, then click **Add** and **Save**.)*
     - **Category:** Select **`Chat Bot`**.
     - **Client Type:** Select **`Confidential`**.
       > **Critical:** Do **not** select `Public`. `michanbot-twitch` uses the server-side Authorization Code Grant Flow (requiring `client_secret` and non-expiring refresh tokens) and Client Credentials Grant Flow (for App Access Tokens used to create EventSub webhooks).
     - Complete the **"I'm not a robot"** check and click **Create**.
  5. Back in the **Applications** list, find your new app under **Developer Applications** and click **Manage**:
     - Copy **Client ID** (public identifier; you will store it in Cloudflare secret `TWITCH_CLIENT_ID`).
     - Click **New Secret**, confirm, and **copy the Client Secret immediately** (Twitch displays it only once; generating another secret invalidates the previous one). You will store it in Cloudflare secret `TWITCH_CLIENT_SECRET`.

> **Using [Option A (`/setup` wizard)](#option-a-cli-deploy--built-in-self-destructing-setup-wizard-setup--easiest-cli-flow)?** Skip [2.3](#23-look-up-exact-numeric-user-ids-using-official-twitch-helix-api) and jump directly to **[2.4 Generate an EventSub Signing Secret](#24-generate-an-eventsub-signing-secret)**.

### 2.3 Look Up Exact Numeric User IDs (Using Official Twitch Helix API)

*(Option B only — **[Option A (`/setup` wizard)](#option-a-cli-deploy--built-in-self-destructing-setup-wizard-setup--easiest-cli-flow)** resolves both numeric user IDs automatically.)*

Both `TWITCH_BROADCASTER_ID` and `TWITCH_BOT_ID` must be numeric strings. Do not rely on third-party lookup sites — query Twitch Helix directly using the Client ID and Client Secret you just created:

```sh
export TWITCH_CLIENT_ID="<paste-client-id>"
export TWITCH_CLIENT_SECRET="<paste-client-secret>"

# 1. Mint a short-lived App Access Token (Client Credentials Grant)
APP_TOKEN=$(curl -sS -X POST "https://id.twitch.tv/oauth2/token" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  --data-urlencode "client_id=$TWITCH_CLIENT_ID" \
  --data-urlencode "client_secret=$TWITCH_CLIENT_SECRET" \
  --data-urlencode "grant_type=client_credentials" | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); if (!d.access_token) { console.error(d); process.exit(1); } console.log(d.access_token);")

# 2. Look up both accounts by lowercase login
curl -sS "https://api.twitch.tv/helix/users?login=<broadcaster_login>&login=<bot_login>" \
  -H "Authorization: Bearer $APP_TOKEN" \
  -H "Client-Id: $TWITCH_CLIENT_ID"
```

Record the returned `"id"` and lowercase `"login"` for both accounts:
- **Main Streamer Account:** `TWITCH_BROADCASTER_ID` and `TWITCH_BROADCASTER_LOGIN`
- **Bot Account:** `TWITCH_BOT_ID` and `TWITCH_BOT_LOGIN`

### 2.4 Generate an EventSub Signing Secret

Twitch requires `transport.secret` to be an **ASCII string between 10 and 100 characters**. Generate a strong 64-character hex secret and keep it in your terminal session (or a password manager) — you will use the **exact same value** both in Cloudflare secret `TWITCH_EVENTSUB_SECRET` and when creating EventSub subscriptions (automatically via `/setup` in Option A, or manually in Part 5 for Option B):

```sh
export TWITCH_EVENTSUB_SECRET=$(openssl rand -hex 32)
```

Never commit `TWITCH_CLIENT_SECRET`, `TWITCH_EVENTSUB_SECRET`, or `$APP_TOKEN` to Git.

> **Using [Option A (`/setup` wizard)](#option-a-cli-deploy--built-in-self-destructing-setup-wizard-setup--easiest-cli-flow)?** Your Twitch Developer Console prerequisites are complete — continue to **[Part 3.1](#31-clone--create-twitch-cloudflare-resources-reuse-brains-queue)** (if you have not provisioned Cloudflare KV/D1 yet) or return to **[Option A](#option-a-cli-deploy--built-in-self-destructing-setup-wizard-setup--easiest-cli-flow)** to upload secrets and open `/setup`.

---

## Part 3: Cloudflare Resources, Config & Deterministic Bootstrap Deployment

`michanbot-brain` and `michanbot-twitch` share **one Cloudflare Queue** (created once during Brain setup) and reference each other via **Cloudflare Service Bindings** (`MICHANBOT_BRAIN` ↔ `MICHANBOT_TWITCH`). Because Cloudflare requires a Service Binding's target Worker to already exist at deploy time, follow this exact 3-step bootstrap order on a fresh Cloudflare account:

1. Bootstrap-deploy `michanbot-brain` (`npm run deploy:bootstrap` in Brain) without `MICHANBOT_TWITCH` or Queue consumers active yet.
2. Deploy `michanbot-twitch` (this Worker) with `MICHANBOT_BRAIN` pointing to Brain.
3. Run full `npm run deploy` in `michanbot-brain` to activate `MICHANBOT_TWITCH`, the shared Queue consumer, and scheduled cleanup.

### 3.1 Clone & Create Twitch Cloudflare Resources (Reuse Brain's Queue)

- **Target: Cloudflare Account** (run inside your `michanbot-twitch-public` checkout)

Do **not** create a second Queue — reuse the exact Queue name you already created during `michanbot-brain` setup (e.g. `my-bot-replies`). Clone this repository and create only Twitch's two KV namespaces and one D1 database:

```sh
git clone https://github.com/michanbot19/michanbot-twitch-public.git
cd michanbot-twitch-public
npm ci

# 1. Create Twitch's two KV namespaces (note the 32-character ID printed for each)
npx wrangler kv namespace create MY_TWITCH_TOKENS
npx wrangler kv namespace create MY_TWITCH_CONFIG

# 2. Create Twitch's D1 database (note the UUID database_id printed)
npx wrangler d1 create my-twitch-reminders
```

> The D1 tables (`twitch_message_dedup`, `twitch_break_reminders`, and `twitch_setup_state`) are created automatically by the Worker on first use and daily cleanup — no manual SQL step is required for `michanbot-twitch`.

### 3.2 Bootstrap-Deploy `michanbot-brain` First

Before deploying `michanbot-twitch`, create Brain's resources (including the shared Queue `my-bot-replies`, `MICHANBOT_CONFIG` KV with `gemini:persona:core`, and `CHAT_MEMORY_DB` D1 with migrations `0001` + `0002`), configure Brain's `wrangler.jsonc` with `MICHANBOT_TWITCH` set to `<your-twitch-worker-name>`, and run **`npm run deploy:bootstrap`** inside `michanbot-brain`. See [michanbot-brain-public `docs/SETUP_GUIDE.md`](https://github.com/michanbot19/michanbot-brain-public/blob/main/docs/SETUP_GUIDE.md) for Brain's exact steps.

### 3.3 Generate and Fill `wrangler.jsonc`

- **Target: Cloudflare Account** (inside `michanbot-twitch-public`)

```sh
npm run setup
```

Open the generated, **git-ignored** `wrangler.jsonc` and replace **every** required resource placeholder:

- `name`: `"<your-twitch-worker-name>"` (must match what you planned in Part 1 and configured in Brain's `MICHANBOT_TWITCH` service binding)
- `services[0].service`: `"<your-brain-worker-name>"` (omit `"environment"` unless your Brain Worker uses a named Wrangler environment)
- `queues.producers[0].queue`: `"my-bot-replies"` (exact shared Queue name created during Brain setup)
- `kv_namespaces[0].id`: 32-char ID of `MY_TWITCH_TOKENS` (keep `"binding": "MICHANBOT_TOKENS"`)
- `kv_namespaces[1].id`: 32-char ID of `MY_TWITCH_CONFIG` (keep `"binding": "TWITCH_CONFIG"`)
- `d1_databases[0].database_id`: UUID of `my-twitch-reminders` (keep `"binding": "TWITCH_REMINDERS_DB"`)
- Optional identity vars (`TWITCH_BROADCASTER_ID`, `TWITCH_BROADCASTER_LOGIN`, `TWITCH_BOT_ID`, `TWITCH_BOT_LOGIN`, `TWITCH_REDIRECT_URI`): `wrangler.example.jsonc` leaves all five **commented out (omitted) by default** for `/setup` wizard mode (recommended). Only uncomment and fill all four identity vars (plus optional `TWITCH_REDIRECT_URI`) if you prefer Manual Wrangler-managed identity—do **not** uncomment placeholder values. Either way, keep `michanbot-brain`'s `vars.BOT_LOGIN` aligned with your Twitch Bot Account's lowercase login.
- Keep `MODULE_DELIVERY: "twitch-api"`, `MODULE_REMINDERS: "native"` (or `"disabled"`), `REMINDER_LANGUAGE: "English"` (or `"Thai"` / `"Japanese"`), `observability.redact_query_string: true`, and both cron triggers unchanged.

> **Private repository note:** In public clones, `/wrangler.jsonc` is git-ignored so personal resource IDs are never committed accidentally. Only commit non-secret `wrangler.jsonc` if you intentionally maintain a **private** deployment repository connected to Cloudflare Workers Builds—and never place secrets in `wrangler.jsonc`.

Validate everything locally before touching Cloudflare:

```sh
npm run typecheck
npm test
npm run deploy:check
```

### 3.4 Upload Required `TWITCH_CONFIG` KV Instructions

Create a local (untracked) `twitch-instructions.txt` describing how the bot should behave in your Twitch chat (see [docs/PLATFORM_PERSONA.md](PLATFORM_PERSONA.md)), then upload it to your `TWITCH_CONFIG` KV namespace:

```sh
npx wrangler kv key put "instructions" \
  --binding=TWITCH_CONFIG \
  --path=./twitch-instructions.txt \
  --remote \
  --config wrangler.jsonc
```

*(Optional)* Upload custom emote meanings (`emotes` key) or Channel Points reward rules (`redemptions` key) to `TWITCH_CONFIG` as documented in [docs/PLATFORM_PERSONA.md](PLATFORM_PERSONA.md) (or manage them in `/admin`).

### 3.5 Deploy Twitch, Complete Brain's Binding, and Upload Secrets

First deploy `michanbot-twitch` so Cloudflare creates the Worker script, then run full `npm run deploy` in `michanbot-brain` to attach its reciprocal `MICHANBOT_TWITCH` binding, and upload Twitch's three secrets:

```sh
# Inside michanbot-twitch:
npm run deploy

# Inside michanbot-brain (now that your Twitch Worker exists):
# npm run deploy

# Back in michanbot-twitch — upload secrets:
printf '%s' "$TWITCH_CLIENT_ID" | npx wrangler secret put TWITCH_CLIENT_ID --config wrangler.jsonc
printf '%s' "$TWITCH_CLIENT_SECRET" | npx wrangler secret put TWITCH_CLIENT_SECRET --config wrangler.jsonc
printf '%s' "$TWITCH_EVENTSUB_SECRET" | npx wrangler secret put TWITCH_EVENTSUB_SECRET --config wrangler.jsonc
```

### 3.6 Confirm the Worker Is Online & Callback URL Matches

```sh
curl -sS "https://<your-twitch-worker-name>.<your-subdomain>.workers.dev/"
```

Expected response (HTTP `200`, confirming Worker configuration readiness — not live Twitch API reachability):

```json
{
  "status": "online",
  "service": "michanbot-twitch",
  "readiness": "configuration",
  "bot": "<bot_login>",
  "channel": "<broadcaster_login>",
  "architecture": "twitch-adapter-v5",
  "messageMode": "all-chat",
  "modular": true,
  "moduleConfigurationValid": true,
  "modules": {
    "delivery": { "configured": "twitch-api", "valid": true },
    "reminders": { "configured": "native", "valid": true }
  }
}
```

*(Optional `emotes` and `redemptions` keys appear under `modules` only when `MODULE_EMOTES` or `MODULE_REDEMPTIONS` is explicitly configured in Wrangler `vars`.)*

Double-check that the exact URL printed by `npm run deploy` + `/oauth/callback` matches **both** `vars.TWITCH_REDIRECT_URI` in `wrangler.jsonc` (if set) **and** **OAuth Redirect URLs** in your Twitch Developer Console app. If your subdomain differed from what you planned in Part 1, update both places now and re-run `npm run deploy`.

---

## Part 4: Built-In OAuth Authorization (Zero Temporary Hack APIs)

`michanbot-twitch` hosts its own production OAuth routes with CSRF `state` protection, `force_verify=true`, and strict account-ID verification — **you never need a temporary local script, manual authorize URL, or `localhost` redirect hack.**

Complete **both** browser flows below, paying strict attention to which Twitch account is signed in for each URL.

### Step 4A — Authorize the Bot Account

- **Target: Bot Account (`TWITCH_BOT_LOGIN`)**
  1. Open a **private / incognito browser window** (or a separate browser profile) so your Main Streamer Twitch session cannot interfere.
  2. Sign in to `https://www.twitch.tv` as the **Bot Account**.
  3. Open:
     ```text
     https://<your-twitch-worker-name>.<your-subdomain>.workers.dev/oauth/start
     ```
  4. On Twitch's authorization screen, verify the **signed-in username at the top is your Bot Account** and that the requested permissions are:
     - `user:read:chat`
     - `user:write:chat`
     - `user:bot`
     - `user:read:emotes` *(allows Twitch's `Get User Emotes` API to verify which emotes the bot account can actually send in Emote Replies)*
  5. Click **Authorize**.
  6. You should land on `/oauth/callback` with HTTP `200`:
     ```text
     Bot (<bot_login>) OAuth connected successfully!
     ```
     The Worker stores the bot's access token and refresh token in `MICHANBOT_TOKENS` KV under `"bot_oauth"` and refreshes it automatically.
     *(If you accidentally signed in as the Main Streamer Account, the Worker refuses with HTTP `403: Wrong Twitch account. Please authorize as <bot_login>.`)*
  7. *(Optional — only if you want the bot to use your channel's **follower** emotes in Emote Replies)*: Have your **Bot Account** follow your Main Streamer channel on Twitch. Following is not required and is never assumed.
  8. *(Optional — only if enabling Follower Greeting)*: While still signed in as the **Bot Account**, open `https://<your-twitch-worker-name>.<your-subdomain>.workers.dev/oauth/start?feature=follows` and approve `moderator:read:followers`.

### Step 4B — Authorize the Main Streamer (Broadcaster) Account

- **Target: Main Streamer Account (`TWITCH_BROADCASTER_LOGIN`)**
  1. In a browser session signed in to `https://www.twitch.tv` as your **Main Streamer Account**, open:
     ```text
     https://<your-twitch-worker-name>.<your-subdomain>.workers.dev/oauth/broadcaster/start
     ```
  2. On Twitch's authorization screen, verify the **signed-in username at the top is your Main Streamer Account** and that the requested permissions are:
     - `channel:bot` *(authorizes your app to receive `channel.chat.message` EventSub webhooks for your channel even if the bot is not a moderator)*
     - `channel:read:redemptions` *(authorizes your app to receive Channel Points custom reward redemption webhooks and list your channel's custom rewards in `/admin`)*
  3. Click **Authorize**.
  4. You should land on `/oauth/callback` with HTTP `200`:
     ```text
     Broadcaster (<broadcaster_login>) authorized channel:bot and channel:read:redemptions successfully! Read-only Channel Points token stored for /admin reward listing.
     ```
     The Worker verifies your broadcaster identity and stores only the read-only broadcaster token (`broadcaster_redemptions_oauth`) so `/admin → Point Redemption` can list your custom rewards directly from Twitch (flows granting only `channel:bot` still discard the broadcaster token immediately).

### Step 4C (Recommended; Required for Follower Greeting) — Mod the Bot in Your Channel

- **Target: Main Streamer Account**
  1. Open your own Twitch channel chat (`https://www.twitch.tv/<broadcaster_login>`).
  2. Run:
     ```text
     /mod <bot_login>
     ```
  Modding the bot prevents slow-mode, follower-only mode, or chat rate-limit drops when the bot replies, and is **required by Twitch** if you enable `channel.follow` v2 Follower Greetings.

---

## Part 5: Register Twitch EventSub Webhook Subscriptions

Twitch EventSub `webhook` subscriptions are created server-to-server using an **App Access Token** (`grant_type=client_credentials`) against Twitch's official Helix API. Twitch immediately sends a verification challenge to your Worker's `POST /twitch` endpoint and verifies your `TWITCH_EVENTSUB_SECRET` HMAC signature.

### 5.1 Mint a Fresh App Access Token

```sh
export TWITCH_WORKER_HOST="<your-twitch-worker-name>.<your-subdomain>.workers.dev"
export TWITCH_BROADCASTER_ID="<numeric-broadcaster-id>"
export TWITCH_BOT_ID="<numeric-bot-id>"

APP_TOKEN=$(curl -sS -X POST "https://id.twitch.tv/oauth2/token" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  --data-urlencode "client_id=$TWITCH_CLIENT_ID" \
  --data-urlencode "client_secret=$TWITCH_CLIENT_SECRET" \
  --data-urlencode "grant_type=client_credentials" | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); if (!d.access_token) { console.error(d); process.exit(1); } console.log(d.access_token);")
```

### 5.2 Subscribe to `channel.chat.message` (Required)

```sh
curl -sS -X POST "https://api.twitch.tv/helix/eventsub/subscriptions" \
  -H "Authorization: Bearer $APP_TOKEN" \
  -H "Client-Id: $TWITCH_CLIENT_ID" \
  -H "Content-Type: application/json" \
  -d "{
    \"type\": \"channel.chat.message\",
    \"version\": \"1\",
    \"condition\": {
      \"broadcaster_user_id\": \"$TWITCH_BROADCASTER_ID\",
      \"user_id\": \"$TWITCH_BOT_ID\"
    },
    \"transport\": {
      \"method\": \"webhook\",
      \"callback\": \"https://$TWITCH_WORKER_HOST/twitch\",
      \"secret\": \"$TWITCH_EVENTSUB_SECRET\"
    }
  }"
```

### 5.3 Subscribe to Channel Points Redemptions (Optional — Affiliate/Partner Channels)

Only needed if you configured custom reward rules under the `"redemptions"` key in `TWITCH_CONFIG` KV:

```sh
curl -sS -X POST "https://api.twitch.tv/helix/eventsub/subscriptions" \
  -H "Authorization: Bearer $APP_TOKEN" \
  -H "Client-Id: $TWITCH_CLIENT_ID" \
  -H "Content-Type: application/json" \
  -d "{
    \"type\": \"channel.channel_points_custom_reward_redemption.add\",
    \"version\": \"1\",
    \"condition\": {
      \"broadcaster_user_id\": \"$TWITCH_BROADCASTER_ID\"
    },
    \"transport\": {
      \"method\": \"webhook\",
      \"callback\": \"https://$TWITCH_WORKER_HOST/twitch\",
      \"secret\": \"$TWITCH_EVENTSUB_SECRET\"
    }
  }"
```

### 5.4 Subscribe to Follower Greetings (`channel.follow` v2 — Optional)

Requires `/mod <bot_login>` in your channel AND Bot Account authorization for `moderator:read:followers` (`/oauth/start?feature=follows`), plus enabling the feature in `/admin → Follower Greeting` (or setting `features` in `TWITCH_CONFIG` KV):

```sh
curl -sS -X POST "https://api.twitch.tv/helix/eventsub/subscriptions" \
  -H "Authorization: Bearer $APP_TOKEN" \
  -H "Client-Id: $TWITCH_CLIENT_ID" \
  -H "Content-Type: application/json" \
  -d "{
    \"type\": \"channel.follow\",
    \"version\": \"2\",
    \"condition\": {
      \"broadcaster_user_id\": \"$TWITCH_BROADCASTER_ID\",
      \"moderator_user_id\": \"$TWITCH_BOT_ID\"
    },
    \"transport\": {
      \"method\": \"webhook\",
      \"callback\": \"https://$TWITCH_WORKER_HOST/twitch\",
      \"secret\": \"$TWITCH_EVENTSUB_SECRET\"
    }
  }"
```

### 5.5 Verify Subscription Status Is `"enabled"`

Wait 2–3 seconds for Twitch to complete the callback challenge against `/twitch`, then list your subscriptions:

```sh
curl -sS "https://api.twitch.tv/helix/eventsub/subscriptions" \
  -H "Authorization: Bearer $APP_TOKEN" \
  -H "Client-Id: $TWITCH_CLIENT_ID"
```

Confirm every created subscription has `"status": "enabled"`.
*(If you ever need to remove a failed or old subscription: `curl -X DELETE "https://api.twitch.tv/helix/eventsub/subscriptions?id=<subscription-id>" -H "Authorization: Bearer $APP_TOKEN" -H "Client-Id: $TWITCH_CLIENT_ID"`.)*

---

## Part 6: End-to-End Verification & Troubleshooting

1. Open live logs in two terminals — one in your `michanbot-twitch` checkout and one in your `michanbot-brain` checkout:
   ```sh
   # Terminal 1 (inside michanbot-twitch):
   npx wrangler tail --config wrangler.jsonc

   # Terminal 2 (inside michanbot-brain):
   npx wrangler tail --config wrangler.jsonc
   ```
2. In your **Main Streamer Account**'s Twitch chat, send a message mentioning the bot:
   ```text
   @<bot_login> hello!
   ```
3. You should see:
   - `michanbot-twitch` receives the verified EventSub webhook and enqueues the message to your Queue.
   - `michanbot-brain` consumes the Queue message, calls Gemini, and invokes `MICHANBOT_TWITCH.deliverReply()`.
   - `michanbot-twitch` posts the reply in chat as the **Bot Account**.

### Common Setup Issues

| Symptom | Cause | Fix |
| --- | --- | --- |
| Twitch shows `redirect_mismatch` on `/oauth/start` or `/oauth/broadcaster/start` | `TWITCH_REDIRECT_URI` does not exactly match **OAuth Redirect URLs** in Twitch Developer Console | Ensure both are `https://<your-worker-host>/oauth/callback` with no trailing slash, and click **Add** + **Save** in Twitch Developer Console. |
| Twitch `/oauth/callback` returns `502 Twitch OAuth exchange failed` | Twitch app Client Type was set to `Public`, or `TWITCH_CLIENT_SECRET` is stale/wrong | Set Client Type to **`Confidential`**, generate a new secret if needed, and re-run `npx wrangler secret put TWITCH_CLIENT_SECRET --config wrangler.jsonc`. |
| `/oauth/callback` returns `403 Wrong Twitch account` | Signed into the wrong Twitch account in the browser | Use **Bot Account** (incognito window) for `/oauth/start`, and **Main Streamer Account** for `/oauth/broadcaster/start`. |
| EventSub `POST /eventsub/subscriptions` returns `403 subscription missing proper authorization` | Missing OAuth grant on either account | Complete **both** Step 4A (**Bot Account** via `/oauth/start`) and Step 4B (**Main Streamer Account** via `/oauth/broadcaster/start`), then retry. |
| EventSub subscription shows `webhook_callback_verification_failed` | `TWITCH_EVENTSUB_SECRET` in Cloudflare does not match `transport.secret`, or callback URL is wrong | Re-put `TWITCH_EVENTSUB_SECRET` with the exact 10–100 ASCII char secret, verify `curl https://<host>/twitch` returns HTTP `200`, delete the failed subscription, and re-create it. |
| `GET /` returns `503 misconfigured` mentioning `TWITCH_CONFIG` | Missing `instructions` key in `TWITCH_CONFIG` KV | Re-run Step 3.4 with `--remote --config wrangler.jsonc`. |
| Chat message arrives in Twitch logs but no reply appears | `BOT_LOGIN` in Brain doesn't match `TWITCH_BOT_LOGIN`, or Brain secrets/KV (`GEMINI_API_KEY`, `gemini:persona:core`) are missing | Run `npx wrangler tail --config wrangler.jsonc` inside `michanbot-brain` for the named configuration error and repair command. |
| Emote Replies sends no emotes, or `/admin → Emotes` warns about `user:read:emotes` | Bot OAuth token was authorized before `user:read:emotes` was added | Open `/admin → Emotes` and re-authorize the **Bot Account** (use **Copy Login URL** in an Incognito window). Emotes fail closed with zero emotes in replies until verified. |
| Channel follower emotes show **Not following** / **Can't send** in `/admin → Emotes` | The Bot Account is not following your channel on Twitch | Have the **Bot Account** follow your channel on Twitch, then refresh `/admin`. |
| Break reminders do not post while streaming live | Break Reminder or Core was switched OFF in `/admin` (or `MODULE_REMINDERS="disabled"`) | Ensure `MODULE_REMINDERS: "native"` in Wrangler vars, and confirm **Core** and **Break Reminder** are switched ON in `/admin`. |
