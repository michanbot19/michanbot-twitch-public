# Twitch adapter module architecture

`michanbot-twitch` separates transport, configuration, and feature modules under strict TypeScript (`src/`):

- `src/worker.ts` / `src/worker-core.ts` — HTTP router (`/`, `/twitch`, `/oauth/*`, `/setup`, `/admin`), Queue consumer (`queue()`), Cron dispatcher, and legacy transitional RPC entrypoint (`deliverReply`, `deliverDiagnosticFailure`, `getBrainInstructions`, `getContextEntries`, `getViewerBroadcastLanguage`).
- `src/config/` — Binding helpers (`bindings.ts` for `BRAIN_SERVICE`, `REPLY_QUEUE`, `TWITCH_TOKENS` with legacy `MICHANBOT_BRAIN` / `MICHANBOT_QUEUE` / `MICHANBOT_TOKENS` fallbacks) and KV/Wrangler identity helpers (`identity.ts`).
- `src/eventsub/` — HMAC-SHA256 webhook verification (`signature.ts`), EventSub normalization (`normalize.ts`), D1-backed enqueue deduplication & queue publishing (`queue.ts`), and webhook handler (`webhook.ts`).
- `src/queue/` — One-way Cloudflare Queue consumer (`consumer.ts`) that loads Twitch platform context, invokes Brain's `processTwitchMessage()` / `finalizeTwitchDelivery()` RPCs, resolves broadcast-language continuations locally, and dispatches replies/diagnostics.
- `src/delivery/` — Chat reply validation (`validate.ts`), D1-backed delivery deduplication (`dedup.ts` → `twitch_message_dedup`), Twitch Helix send (`twitch.ts`), opt-in diagnostic failure delivery (`diagnostic.ts`), emote reply sanitization, and orchestration (`service.ts`).
- `src/reminders/` — Configurable stream break reminder settings (`config.ts`, ON by default), timing (`timing.ts`), persona-neutral language-aware prompt (`prompt.ts`), D1 claim/history repository (`repository.ts`), live-stream check (`twitch.ts`), orchestrator (`service.ts`), cron schedule (`schedule.ts`), and daily D1 cleanup (`cleanup.ts` — purges both 30-day `twitch_break_reminders` and expired `twitch_message_dedup` rows).
- `src/emotes/` — Channel emote glossary matching (`glossary.ts`) and Twitch-verified Emote Replies via `Get User Emotes` (`usage.ts`).
- `src/redemptions/` — Channel Points custom reward rule parsing and weighted prompt selection (`rules.ts`) plus Twitch Helix custom reward listing (`rewards.ts`).
- `src/follows/` — Opt-in follower greeting configuration (`config.ts`).
- `src/oauth/` — Bot & broadcaster OAuth flows (`handlers.ts`) and automatic bot + read-only broadcaster redemptions token refresh (`token.ts`).
- `src/setup/` & `src/admin/` & `src/ui/` — Self-destructing `/setup` wizard and ongoing `/admin` configuration UI.
- `src/context-provider.ts`, `src/platform-instructions.ts`, `src/stream-context.ts`, `src/viewer-language.ts`, `src/triggers.ts` — v1 Context Provider assembly, verified stream-status lookup, and cold-start viewer broadcast language lookup.

## Module selectors (`vars`)

Configure explicitly in `wrangler.jsonc` `vars` (omitted required modules fail closed; there are no silent defaults for `MODULE_DELIVERY` or `MODULE_REMINDERS`):

| Variable | Values | Notes |
| --- | --- | --- |
| `MODULE_DELIVERY` | `"twitch-api"` | Required. |
| `MODULE_REMINDERS` | `"native"` \| `"disabled"` | Required. `"native"` allows Break Reminder in `/admin` (ON by default); `"disabled"` acts as a hard kill switch. Daily `0 0 * * *` D1 cleanup still runs even when `"disabled"`. |
| `MODULE_EMOTES` | `"kv"` \| `"disabled"` | Optional (defaults to `"kv"`). Disabling turns off both emote glossary matching and Emote Replies. |
| `MODULE_REDEMPTIONS` | `"kv"` \| `"disabled"` | Optional (defaults to `"kv"`). Disabling skips Channel Points redemptions without deleting KV data. |

## Verification

```sh
npm ci
npm run typecheck
npm test
npx wrangler deploy --dry-run --config wrangler.example.jsonc
```
