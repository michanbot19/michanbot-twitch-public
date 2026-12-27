# Twitch account identity configuration

`michanbot-twitch` has no hardcoded Twitch user IDs or logins in runtime code (`src/config/identity.ts`).

## Two ways to configure identity

1. **Via `/setup` wizard (recommended — stored in `TWITCH_CONFIG` KV under key `"identity"`):**
   - **Omit** `TWITCH_BROADCASTER_ID`, `TWITCH_BROADCASTER_LOGIN`, `TWITCH_BOT_ID`, `TWITCH_BOT_LOGIN`, and `TWITCH_REDIRECT_URI` from `wrangler.jsonc` `vars`. (`wrangler.example.jsonc` leaves all five commented out by default so `npm run deploy:check` passes cleanly once required Cloudflare resource IDs are filled in.)
   - Do **not** uncomment placeholder strings—`npm run deploy:check` and `npm run check:fork` reject placeholder or partial identity vars. *(For defense in depth, runtime `resolveEffectiveEnv()` also ignores legacy placeholder strings if ever deployed, but omitting the optional vars is the canonical wizard configuration.)*
   - Open `/setup` to resolve numeric user IDs automatically from your usernames via Twitch Helix and auto-detect `https://<your-worker-host>/oauth/callback`.
   - Later username updates in `/admin → Core → Twitch Accounts` update this KV record.
2. **Via explicit Wrangler `vars` in `wrangler.jsonc` (or `wrangler.fork.jsonc`):**
   - `TWITCH_BROADCASTER_ID` — numeric Twitch user ID of the Main Streamer account.
   - `TWITCH_BROADCASTER_LOGIN` — lowercase Twitch login of the Main Streamer account.
   - `TWITCH_BOT_ID` — numeric Twitch user ID of the Bot account.
   - `TWITCH_BOT_LOGIN` — lowercase Twitch login of the Bot account.
   - `TWITCH_REDIRECT_URI` — exact `https://<your-worker-host>/oauth/callback` URL (optional; omit to auto-detect from the Worker URL).
   - **Precedence:** Valid explicit Wrangler `vars` always take precedence over `TWITCH_CONFIG` KV (with zero KV reads on the fast path). When controlled by Wrangler `vars`, `/admin` displays a **Controlled by Wrangler env** badge and rejects KV identity writes with HTTP `409`.

## Validation rules & credential hygiene

- Broadcaster and bot must be **separate** Twitch accounts (distinct numeric IDs and distinct lowercase logins).
- Account IDs and logins are non-secret configuration; keep `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET`, `TWITCH_EVENTSUB_SECRET`, `SETUP_TOKEN`, and `ADMIN_TOKEN` strictly in Cloudflare Secrets.
- **Broadcaster OAuth credential cleanup on identity change:** Changing the configured broadcaster account in `/setup` or `/admin` automatically removes any obsolete `broadcaster_redemptions_oauth` token from `TWITCH_TOKENS` (or legacy `MICHANBOT_TOKENS`) KV and clears `broadcaster_grants` in `TWITCH_CONFIG` KV so stale credentials cannot be reused for another broadcaster. If `TWITCH_BROADCASTER_ID` is changed via Wrangler `vars`, runtime checks and periodic hourly `/oauth2/validate` also reject and delete mismatched broadcaster tokens automatically.
- **No Brain `BOT_LOGIN` duplication required:** Under the one-way `Twitch → Brain` architecture, `michanbot-twitch` passes its active bot login directly on every Brain RPC call. Changing your Twitch Bot Account in `/setup` or `/admin` takes effect without editing Brain's `wrangler.jsonc`. *(Only legacy Brain-owned Queue consumers still require `vars.BOT_LOGIN` in Brain.)*

## Verification

```sh
npm run typecheck
npm test
npx wrangler deploy --dry-run --config wrangler.example.jsonc
```
