# Step 1: Accounts & Twitch App (`michanbot-twitch`)

> **Browser-based deployment workflow** · **Estimated time:** ~15–20 minutes *(faster if both Twitch accounts and 2FA are already ready)* · **Tools needed:** Just your web browser (no terminal or coding tools).
>
> *Prefer deploying from your terminal with Wrangler CLI and a local git-ignored `wrangler.jsonc` instead? Use the [Developer / CLI Setup Guide](../SETUP_GUIDE.md).*

> **Before you start:** Make sure you have already set up **[michanbot-brain-public](https://github.com/michanbot19/michanbot-brain-public)** in your Cloudflare account. Keep your **Brain Worker name** (e.g. `my-bot-brain`) handy—you will not need to edit Brain again after deploying Twitch.

## 1. Make your own private copy on GitHub

1. Open the public **[michanbot-twitch-public](https://github.com/michanbot19/michanbot-twitch-public)** repository page on GitHub.
2. Click **Use this template** → **Create a new repository** *(if "Use this template" is not shown, click **+** in the top-right of GitHub → **Import repository** and paste `https://github.com/michanbot19/michanbot-twitch-public.git`)*.
3. Name it (for example `my-bot-twitch`), set visibility to **Private**, and click **Create repository**.

> **How private repository configuration works:** In this browser-based workflow, you will create a non-secret `wrangler.jsonc` inside your own **Private** GitHub copy so Cloudflare Workers Builds can deploy it automatically. Never paste Twitch Client Secrets, EventSub Secrets, `SETUP_TOKEN`, or `ADMIN_TOKEN` into GitHub—all secrets live strictly in Cloudflare Dashboard. Do not switch your personal copy to Public later without removing `wrangler.jsonc` and rewriting Git history.

## 2. Prepare two Twitch accounts

You need two separate Twitch accounts—do not use the same account for both:

| Account | What it's for | Requirements |
| --- | --- | --- |
| **Main Streamer Account** | Your channel where the bot will chat | Verified email + **Two-Factor Authentication (2FA)** enabled |
| **Dedicated Bot Account** | The separate account your bot uses to send replies | Verified email (not banned in your channel) |

> **Tip:** You do **not** need to look up numeric Twitch user IDs—the built-in `/setup` wizard in Step 3 finds them automatically from your usernames.

## 3. Register a Twitch Developer App

Sign in as your **Main Streamer Account** (with 2FA turned on):

1. Open the Twitch Developer Console at <https://dev.twitch.tv/console/apps> and click **Register Your Application**.
2. Fill in the form:
   - **Name:** Any unique app name (e.g. `my-channel-chat-bot`). **Do not include the word `Twitch`**—Twitch rejects application names containing `"Twitch"`.
   - **OAuth Redirect URLs:** Enter `http://localhost` for now and click **Add**. *(In Step 3, the `/setup` page will show your exact Worker link so you can paste it here.)*
   - **Category:** `Chat Bot`
   - **Client Type:** **`Confidential`** *(important—do not pick Public)*.
3. Complete the captcha and click **Create**.
4. Click **Manage** on your new app:
   - Copy the **Client ID**.
   - Click **New Secret**, confirm, and **copy the Client Secret right away** (Twitch only shows it once).
   - Save both in a password manager or private note—never paste them into GitHub.

---

## Quick check before Step 2

- [ ] `michanbot-brain` is deployed in your Cloudflare account and you noted its Worker name
- [ ] You have your own **private** `michanbot-twitch` repository on GitHub
- [ ] Both your **Main Streamer** (with 2FA) and **Bot** Twitch accounts are ready
- [ ] You saved your Twitch **Client ID** and **Client Secret** privately

**Next:** [Step 2 — Create Storage & Settings in Cloudflare](02-cloudflare-resources.md) *(~10–15 min)*
