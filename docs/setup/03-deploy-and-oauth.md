# Step 3: Deploy & Run the Built-In `/setup` Wizard (`michanbot-twitch`)

> **Browser-based deployment workflow** · **Estimated time:** ~15–20 minutes · **Tools needed:** Cloudflare Dashboard + Twitch Developer Console + your browser.

Now you will deploy `michanbot-twitch` from GitHub, save your private keys in Cloudflare, and finish connecting Twitch using the guided `/setup` page. *(Because `michanbot-twitch` connects to Brain one-way and owns its own Queue, you do **not** need to edit or redeploy Brain!)*

## 1. Deploy from GitHub in Cloudflare Dashboard

1. Open **[Workers & Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages)** in Cloudflare Dashboard.
2. Click **Create application → From Git repository → Connect GitHub** (or pick an already-connected GitHub account) and select your private `michanbot-twitch` repository.
3. Keep the default deploy command (`npx wrangler deploy`) and click **Deploy**.
4. Once deployed, open your new Twitch Worker → **Settings → Domains** and copy your Worker's public `workers.dev` URL (it looks like `https://my-bot-twitch.your-subdomain.workers.dev`).

## 2. Add your secrets in Cloudflare Dashboard

Inside your Twitch Worker, open **Settings → Variables and Secrets**, and click **Add** for each of these five **Secrets** *(choose Type: **Secret** for all five)*:

| Secret name | What to paste |
| --- | --- |
| `TWITCH_CLIENT_ID` | Your Twitch App **Client ID** from Step 1 |
| `TWITCH_CLIENT_SECRET` | Your Twitch App **Client Secret** from Step 1 |
| `TWITCH_EVENTSUB_SECRET` | Any random password you invent (10–100 letters/numbers, e.g. from a password generator) |
| `SETUP_TOKEN` | A temporary passphrase you invent (**at least 16 characters**) to unlock `/setup` |
| `ADMIN_TOKEN` | A strong password you invent (**at least 16 characters**) to unlock `/admin` later |

Click **Deploy** / **Save** to apply your secrets.

## 3. Finish setup in the `/setup` browser wizard

1. Open **`https://<your-worker-url>/setup`** in your browser and enter your `SETUP_TOKEN`.
2. Follow the numbered steps right inside the page:
   - **Copy OAuth Redirect URL:** Copy the exact `https://.../oauth/callback` link shown by the wizard, open your Twitch App in <https://dev.twitch.tv/console/apps> → **Manage**, replace the temporary `http://localhost` redirect URL with it, and click **Save**.
   - **Save Twitch Accounts:** Type your **Main Streamer** and **Bot** usernames and save—the wizard looks up both numeric IDs automatically and saves them to `TWITCH_CONFIG` KV.
   - **Twitch Chat Instructions:** Paste or load starter Twitch-specific instructions (your stream's tone, streamer facts, chat rules) and save.
   - **Authorize Bot Account:** Open the Bot OAuth button in a **Private / Incognito browser window**, sign in as your **Bot Account**, and click **Authorize**. This grants chat permissions plus `user:read:emotes` so Twitch can verify which emotes the bot can send in replies. *(Using Incognito prevents accidentally signing in with your Main Streamer account. Following your channel with the Bot Account is optional—only needed if you want it to use your channel's follower emotes.)*
   - **Authorize Main Streamer Account:** Click the Streamer OAuth button in your normal browser window (signed in as your **Main Streamer Account**) and click **Authorize**.
   - **Register Twitch Chat Events:** Click the registration button and wait until it shows connected/enabled.
   - **Lock the setup page:** Click **Complete Setup & Destroy This Page**. The wizard verifies that your accounts, instructions, Bot OAuth, Broadcaster authorization (`channel:bot`), and enabled `channel.chat.message` EventSub subscription are all in place before locking `/setup` to `404` globally. *(If you ever need to re-open `/setup` later, see the recovery SQL in [docs/SETUP_GUIDE.md](../SETUP_GUIDE.md), or manage accounts and features anytime in `/admin`.)*
3. *(Optional tidy-up)* You can now remove `SETUP_TOKEN` from **Settings → Variables and Secrets** in Cloudflare Dashboard.

---

## Quick check before Step 4

- [ ] Your Twitch Worker is deployed and active in Cloudflare Dashboard (with both the `REPLY_QUEUE` producer/consumer and `BRAIN_SERVICE` binding listed under **Settings → Bindings**)
- [ ] All required secrets are saved under **Settings → Variables and Secrets**
- [ ] You completed the `/setup` browser wizard and clicked **Complete Setup & Destroy This Page**

**Next:** [Step 4 — Customize in `/admin` & Test in Twitch Chat](04-eventsub-and-admin.md) *(~10–15 min)*
