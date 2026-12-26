# Isolated fork & independent deployment setup

> **Standard public workflow:** In a clean public checkout, `npm run setup`, `npm run deploy:check`, and `npm run deploy` use the git-ignored `wrangler.jsonc` directly (see [docs/SETUP_GUIDE.md](SETUP_GUIDE.md)). Use the `wrangler.fork.jsonc` commands below only when you want a separate fork config side-by-side with another `wrangler.jsonc`.

## 1. Provision your Cloudflare resources

Create the shared Queue **once** during `michanbot-brain` setup and reuse its exact name here — do **not** create a second Queue:

```sh
npx wrangler kv namespace create MICHANBOT_TOKENS
npx wrangler kv namespace create TWITCH_CONFIG
npx wrangler d1 create my-bot-twitch-reminders
```

## 2. Generate and populate `wrangler.fork.jsonc`

```sh
npm ci
npm run setup:fork
```

Edit `wrangler.fork.jsonc` (JSONC comments are supported) with:
- Your Worker `name` (e.g. `"my-bot-twitch"`)
- `services[0].service`: your deployed `michanbot-brain` Worker name (omit `"environment"` unless targeting a named Wrangler environment)
- `queues.producers[0].queue`: the shared Queue name created during Brain setup (e.g. `"my-bot-replies"`)
- `kv_namespaces`: your 32-char IDs for `MICHANBOT_TOKENS` and `TWITCH_CONFIG`
- `d1_databases[0].database_id`: your D1 UUID for `TWITCH_REMINDERS_DB`
- `vars`:
  - Leave the five commented optional `TWITCH_BROADCASTER_*`, `TWITCH_BOT_*`, and `TWITCH_REDIRECT_URI` lines omitted to configure accounts and auto-detect the callback URL in `/setup` (recommended), **or uncomment and fill** all four identity vars (plus optional `TWITCH_REDIRECT_URI`) for Wrangler-managed identity. Either way, keep `michanbot-brain`'s `vars.BOT_LOGIN` aligned with your Twitch Bot Account's lowercase login.
  - Keep `MODULE_DELIVERY: "twitch-api"`, `MODULE_REMINDERS: "native"` (allows Break Reminder in `/admin`, ON by default; or `"disabled"` as a hard kill switch), and `REMINDER_LANGUAGE: "English"` (fallback default language — `"English"`, `"Thai"`, or `"Japanese"`, customizable anytime in `/admin → Break Reminder`).
  - Keep `observability.redact_query_string: true` and both cron triggers (`"* * * * *"`, `"0 0 * * *"` UTC).

## 3. Bootstrap Brain, deploy Twitch, then complete Brain's binding

Because `michanbot-brain` and `michanbot-twitch` have reciprocal Cloudflare Service Bindings:
1. First run `npm run deploy:bootstrap` in `michanbot-brain` so your Brain Worker exists in Cloudflare without requiring `MICHANBOT_TWITCH` yet.
2. Validate and deploy `michanbot-twitch`:

```sh
npm run check:fork
npm run typecheck:fork
npm test
npm run dry-run:fork
npm run deploy:fork
```

3. Return to `michanbot-brain` and run `npm run deploy` so Brain activates its `MICHANBOT_TWITCH` service binding and Queue consumer.
4. Upload Twitch secrets to your deployed Worker:

```sh
npx wrangler secret put TWITCH_CLIENT_ID --config wrangler.fork.jsonc
npx wrangler secret put TWITCH_CLIENT_SECRET --config wrangler.fork.jsonc
npx wrangler secret put TWITCH_EVENTSUB_SECRET --config wrangler.fork.jsonc
# Optional browser UIs (>= 16 chars each):
npx wrangler secret put SETUP_TOKEN --config wrangler.fork.jsonc
npx wrangler secret put ADMIN_TOKEN --config wrangler.fork.jsonc
```

## 4. Complete OAuth, instructions & EventSub

Continue from [docs/setup/03-deploy-and-oauth.md](setup/03-deploy-and-oauth.md) or [docs/SETUP_GUIDE.md](SETUP_GUIDE.md) to authorize your Bot and Broadcaster accounts, upload `instructions` to `TWITCH_CONFIG` KV, and register EventSub webhooks.

## Local history scan (for maintainers)

Run `npm run security:history` on a complete unshallowed clone (requires Gitleaks) to scan Git history for accidental secrets.
