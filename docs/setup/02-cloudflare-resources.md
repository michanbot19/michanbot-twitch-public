# Step 2: Create Storage & Settings in Cloudflare (`michanbot-twitch`)

> **Browser-based deployment workflow** · **Estimated time:** ~10–15 minutes · **Tools needed:** Cloudflare Dashboard + GitHub in your browser.

In this step you will create Twitch's storage in the **same Cloudflare account** you used for `michanbot-brain`, then create your `wrangler.jsonc` inside your private GitHub repository.

## 1. Create 4 resources in Cloudflare Dashboard

Sign in to <https://dash.cloudflare.com/> (same account as Brain):

### A. Create 1 Queue

1. Open **[Compute & AI → Queues](https://dash.cloudflare.com/?to=/:account/workers/queues)**.
2. Click **Create queue**, name it (for example `my-bot-replies`), and click **Create queue**.
3. Save that exact Queue name—your Twitch Worker acts as both the **producer** and **consumer** of this queue.

### B. Create 2 KV Namespaces

1. Open **[Storage & Databases → Workers KV](https://dash.cloudflare.com/?to=/:account/workers/kv/namespaces)**.
2. Click **Create instance** (or **Create a namespace**) and create:
   - **`my-bot-twitch-tokens`** *(stores your bot's Twitch OAuth tokens; bound as `TWITCH_TOKENS`)* → copy its 32-character **Namespace ID**.
   - **`my-bot-twitch-config`** *(stores your Twitch instructions, emotes, and settings; bound as `TWITCH_CONFIG`)* → copy its 32-character **Namespace ID**.

### C. Create 1 D1 Database

1. Open **[Storage & Databases → D1 SQLite Database](https://dash.cloudflare.com/?to=/:account/workers/d1)**.
2. Click **Create Database**, name it `my-bot-twitch-reminders`, and click **Create**.
3. Copy its **Database ID** (looks like `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`).
   *(No SQL commands needed—`michanbot-twitch` creates its own database tables automatically!)*

## 2. Create your `wrangler.jsonc` in your private GitHub repo

> **Why `.gitignore` lists `/wrangler.jsonc`:** The public repository ignores `/wrangler.jsonc` so local CLI users cannot accidentally push personal resource IDs to a public fork. In this **browser-based workflow**, GitHub's web editor (**Add file → Create new file**) lets you create `wrangler.jsonc` directly inside your **private** repository so Cloudflare Workers Builds can deploy it. Never put secrets inside `wrangler.jsonc`.

1. Open your **private** `michanbot-twitch` repository on GitHub.
2. Open **`wrangler.example.jsonc`** and click the **Copy raw file** button (top-right of the file view).
3. Go back to the repository root, click **Add file → Create new file**, name it **`wrangler.jsonc`**, and paste the copied content. *(Keep `wrangler.example.jsonc` intact so tests and typechecking continue working.)*
4. Update these fields using the table below:

| Field in `wrangler.jsonc` | What to put here |
| --- | --- |
| `name` | Your Twitch Worker name (e.g. `"my-bot-twitch"`) |
| `services[0].service` (`BRAIN_SERVICE`) | Your deployed Brain Worker name (e.g. `"my-bot-brain"`) |
| `queues.producers[0].queue` (`REPLY_QUEUE`) | Your Queue name created above (e.g. `"my-bot-replies"`) |
| `queues.consumers[0].queue` | The **exact same** Queue name as `queues.producers[0].queue` (e.g. `"my-bot-replies"`) |
| `kv_namespaces` → `TWITCH_TOKENS` `id` | The Namespace ID for your tokens KV copied above |
| `kv_namespaces` → `TWITCH_CONFIG` `id` | The Namespace ID for your config KV copied above |
| `d1_databases[0].database_id` | Your D1 Database ID copied above |
| `vars.MODULE_REMINDERS` | `"native"` to allow Break Reminders (ON by default; can be toggled off anytime in `/admin`), or `"disabled"` to disable them completely |
| `vars.REMINDER_LANGUAGE` | Fallback default language: `"English"`, `"Thai"`, or `"Japanese"` *(customizable anytime in `/admin → Break Reminder`)* |

> **Keep the optional Twitch account lines commented out (omitted):** `wrangler.example.jsonc` intentionally leaves `TWITCH_BROADCASTER_ID`, `TWITCH_BROADCASTER_LOGIN`, `TWITCH_BOT_ID`, `TWITCH_BOT_LOGIN`, and `TWITCH_REDIRECT_URI` commented out so the `/setup` wizard in Step 3 can save your real accounts and callback URL directly to `TWITCH_CONFIG` KV (and stay consistent with `npm run deploy:check`). Do **not** uncomment placeholder values.
>
> **No Brain edits needed:** Your Twitch Worker passes your bot username and platform context directly to Brain on every request, so you never need to keep a separate `BOT_LOGIN` or reverse service binding in Brain.

5. Click **Commit changes...** → **Commit changes** to save `wrangler.jsonc`.

> **Using local `git` or an AI coding assistant?** Public clones list `/wrangler.jsonc` in `.gitignore` to prevent accidentally pushing personal resource IDs to a public repository. When deploying via **Cloudflare Workers Builds** from your own **private** repository, either remove `/wrangler.jsonc` from `.gitignore` in that private repo or stage it explicitly with `git add -f wrangler.jsonc` before pushing.

---

## Quick check before Step 3

- [ ] Your Queue, both KV namespaces (`TWITCH_TOKENS` and `TWITCH_CONFIG`), and your D1 database appear in Cloudflare Dashboard
- [ ] Your private GitHub repo has `wrangler.jsonc` saved with your Worker name, Brain Worker name, matching producer + consumer Queue name, both KV IDs, and D1 Database ID (and with the five optional `TWITCH_*` identity/redirect vars left commented out for `/setup`)

**Next:** [Step 3 — Deploy & Run the Built-In `/setup` Wizard](03-deploy-and-oauth.md) *(~15–20 min)*
