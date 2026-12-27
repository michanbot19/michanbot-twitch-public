# OAuth & configuration hardening

`michanbot-twitch` fails closed on missing secrets, invalid bindings, and misconfigured module selectors without logging secret values or OAuth tokens.

## Security & observability safeguards

- **`observability.redact_query_string: true`** is required in `wrangler.example.jsonc` and enforced by `npm run deploy:check` (and `npm run check:fork`) so OAuth callback query parameters (`code`, `state`) are redacted from Cloudflare Worker logs.
- **OAuth CSRF & account binding:** `/oauth/start` and `/oauth/broadcaster/start` store short-lived `oauth_state:*` tokens in `TWITCH_TOKENS` (or legacy `MICHANBOT_TOKENS`) KV with `force_verify=true` and reject mismatched Twitch account IDs with HTTP `403`. Broadcaster authorizations granting only `channel:bot` discard the token immediately; flows granting `channel:read:redemptions` store only that read-only token (`broadcaster_redemptions_oauth`) for listing custom Channel Points rewards in `/admin`.
- **EventSub HMAC verification:** `POST /twitch` verifies Twitch HMAC-SHA256 signatures and enforces a 10-minute replay timestamp tolerance before enqueueing any event.
- **Zero-exposure admin/setup routes:** `/setup` and `/admin` return HTTP `404` when unarmed (`SETUP_TOKEN` / `ADMIN_TOKEN` unset or `< 16` characters), and `/setup` permanently locks itself in D1 (`twitch_setup_state`) once completed.

## Secrets management

Always store secrets using Wrangler Secrets (never in `vars` or Git):

```sh
npx wrangler secret put TWITCH_CLIENT_ID --config wrangler.jsonc
npx wrangler secret put TWITCH_CLIENT_SECRET --config wrangler.jsonc
npx wrangler secret put TWITCH_EVENTSUB_SECRET --config wrangler.jsonc
npx wrangler secret put SETUP_TOKEN --config wrangler.jsonc
npx wrangler secret put ADMIN_TOKEN --config wrangler.jsonc
```

## Health check (`GET /`)

`GET /` validates account identity and `TWITCH_CONFIG` key `"instructions"` (returning `503 misconfigured` if missing/invalid) and reports non-secret module status (`moduleConfigurationValid`, `modules`). It does not expose secrets, KV contents, or ping downstream Twitch/Brain APIs.
