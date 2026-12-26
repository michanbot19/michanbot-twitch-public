# Step 2: Create Storage & Settings in Cloudflare (`michanbot-twitch`)

> **Browser-based deployment workflow** · **Estimated time:** ~10–15 minutes · **Tools needed:** Cloudflare Dashboard + GitHub in your browser.

In this step you will create Twitch's storage in the **same Cloudflare account** you used for `michanbot-brain`, then create your `wrangler.jsonc` inside your private GitHub repository.

## 1. Create 3 resources in Cloudflare Dashboard

Sign in to <https://dash.cloudflare.com/> (same account as Brain):

### A. Create 2 KV Namespaces

1. In the left sidebar, open **Storage & Databases → Workers KV**.
2. Click **Create instance** (or **Create a namespace**) and create:
   - **`MICHANBOT_TOKENS`** *(stores your bot's Twitch login tokens)* → copy its 32-character **Namespace ID**.
   - **`TWITCH_CONFIG`** *(stores your Twitch instructions, emotes, and settings)* → copy its 32-character **Namespace ID**.

### B. Create 1 D1 Database

1. In the left sidebar, open **Storage & Databases → D1 SQL Database**.
2. Click **Create Database**, name it `my-bot-twitch-reminders`, and click **Create**.
3. Copy its **Database ID** (looks like `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`).
   *(No SQL commands needed—`michanbot-twitch` creates its own database tables automatically!)*

> **Do not create a new Queue:** You will reuse the exact same Queue name you created during `michanbot-brain` setup (e.g. `my-bot-replies`).

## 2. Create your `wrangler.jsonc` in your private GitHub repo

> **Why `.gitignore` lists `/wrangler.jsonc`:** The public repository ignores `/wrangler.jsonc` so local CLI users cannot accidentally push personal resource IDs to a public fork. In this **browser-based workflow**, GitHub's web editor (**Add file → Create new file**) lets you create `wrangler.jsonc` directly inside your **private** repository so Cloudflare Workers Builds can deploy it. Never put secrets inside `wrangler.jsonc`.

1. Open your **private** `michanbot-twitch` repository on GitHub.
2. Open **`wrangler.example.jsonc`** and click the **Copy raw file** button (top-right of the file view).
3. Go back to the repository root, click **Add file → Create new file**, name it **`wrangler.jsonc`**, and paste the copied content. *(Keep `wrangler.example.jsonc` intact so tests and typechecking continue working.)*
4. Update these fields using the table below:

| Field in `wrangler.jsonc` | What to put here |
| --- | --- |
| `name` | Your Twitch Worker name (e.g. `"my-bot-twitch"`—you will restore this name in Brain's `services[0].service` right after deploying Twitch in Step 3) |
| `services[0].service` | Your Brain Worker name (e.g. `"my-bot-brain"`) |
| `queues.producers[0].queue` | Your shared Queue name from Brain (e.g. `"my-bot-replies"`) |
| `kv_namespaces` → `MICHANBOT_TOKENS` `id` | The Namespace ID for `MICHANBOT_TOKENS` copied above |
| `kv_namespaces` → `TWITCH_CONFIG` `id` | The Namespace ID for `TWITCH_CONFIG` copied above |
| `d1_databases[0].database_id` | Your D1 Database ID copied above |
| `vars.MODULE_REMINDERS` | `"native"` to allow Break Reminders (ON by default; can be toggled off anytime in `/admin`), or `"disabled"` to disable them completely |
| `vars.REMINDER_LANGUAGE` | Fallback default language: `"English"`, `"Thai"`, or `"Japanese"` *(customizable anytime in `/admin → Break Reminder`)* |

> **Keep the optional Twitch account lines commented out (omitted):** `wrangler.example.jsonc` intentionally leaves `TWITCH_BROADCASTER_ID`, `TWITCH_BROADCASTER_LOGIN`, `TWITCH_BOT_ID`, `TWITCH_BOT_LOGIN`, and `TWITCH_REDIRECT_URI` commented out so the `/setup` wizard in Step 3 can save your real accounts and callback URL directly to `TWITCH_CONFIG` KV (and stay consistent with `npm run deploy:check`). Do **not** uncomment placeholder values.
>
> **Keep Brain's `BOT_LOGIN` in sync:** The **Bot Account** username you enter in `/setup` (or later edit in `/admin`) must match `vars.BOT_LOGIN` in `michanbot-brain`'s `wrangler.jsonc`—`/setup` and `/admin` only update `michanbot-twitch`'s KV and cannot edit Brain's `wrangler.jsonc` automatically.

5. Click **Commit changes...** → **Commit changes** to save `wrangler.jsonc`.

> **Using local `git` or an AI coding assistant?** Public clones list `/wrangler.jsonc` in `.gitignore` to prevent accidentally pushing personal resource IDs to a public repository. When deploying via **Cloudflare Workers Builds** from your own **private** repository, either remove `/wrangler.jsonc` from `.gitignore` in that private repo or stage it explicitly with `git add -f wrangler.jsonc` before pushing.

---

## Quick check before Step 3

- [ ] Both KV namespaces (`MICHANBOT_TOKENS` and `TWITCH_CONFIG`) and your D1 database appear in Cloudflare Dashboard
- [ ] Your private GitHub repo has `wrangler.jsonc` saved with your Worker name, Brain Worker name, shared Queue name, both KV IDs, and D1 Database ID (and with the five optional `TWITCH_*` identity/redirect vars left commented out for `/setup`)

**Next:** [Step 3 — Deploy & Run the Built-In `/setup` Wizard](03-deploy-and-oauth.md) *(~15–20 min)*
