# Cloudflare Workers

STOP. Your knowledge of Cloudflare Workers APIs and limits may be outdated. Always retrieve current documentation before any Workers, KV, R2, D1, Durable Objects, Queues, Vectorize, AI, or Agents SDK task.

## Docs

- https://developers.cloudflare.com/workers/
- MCP: `https://docs.mcp.cloudflare.com/mcp`

For all limits and quotas, retrieve from the product's `/platform/limits/` page. eg. `/workers/platform/limits`

## Commands

| Command | Purpose |
|---------|---------|
| `npm run setup` | Create git-ignored `wrangler.jsonc` from `wrangler.example.jsonc` |
| `npm run typecheck` | Typecheck using `wrangler.example.jsonc` (no private IDs needed) |
| `npm test` | Run unit tests offline without production config |
| `npm run deploy:check` | Validate `wrangler.jsonc` and dry-run bundle |
| `npm run deploy` | Validate `wrangler.jsonc` and deploy |
| `npm run setup:fork` | Optional isolated alias: create `wrangler.fork.jsonc` |
| `npm run check:fork` | Validate `wrangler.fork.jsonc` before dev or deploy |
| `npm run dev:fork` | Guarded local development using `wrangler.fork.jsonc` |
| `npm run deploy:fork` | Guarded deployment using `wrangler.fork.jsonc` |

Run `npm run typecheck` after changing bindings in `wrangler.example.jsonc`. In public clones and CLI workflows, keep your populated `wrangler.jsonc` local (git-ignored). In private repositories deployed via Cloudflare Workers Builds, keep non-secret `wrangler.jsonc` private and never commit `wrangler.fork.jsonc`, `worker-configuration.d.ts`, or secrets.

## Local Explorer (Debugging & Inspection)

When running `npx wrangler dev`, a Local Explorer API is available for inspecting and debugging local Workers, bindings, and storage state. The API base URL is printed in the terminal when the dev server starts.

Key endpoints (relative to the dev server URL):

| Endpoint | Description |
|----------|-------------|
| `GET /cdn-cgi/local/explorer/api/local/workers` | List local Workers and their bindings |
| `GET /cdn-cgi/local/explorer/api/storage/kv/namespaces` | List KV namespaces |
| `GET /cdn-cgi/local/explorer/api/d1/database` | List D1 databases |
| `GET /cdn-cgi/local/explorer/api/r2/buckets` | List R2 buckets |
| `GET /cdn-cgi/local/explorer/api/workers/durable_objects/namespaces` | List Durable Object namespaces |
| `GET /cdn-cgi/local/explorer/api/workflows` | List Workflows |
| `POST /cdn-cgi/local/explorer/api/local/observability/query` | Run a read-only SQL query (SELECT/WITH only) over captured request traces and console logs. Tables: `spans`, `logs` (read attributes via `json(attributes)`). Example: `curl -X POST <base>/cdn-cgi/local/explorer/api/local/observability/query -H 'Content-Type: application/json' -d '{"sql":"SELECT service, name, outcome, duration_ms FROM spans WHERE parent_id IS NULL LIMIT 20"}'` |
| `POST /cdn-cgi/local/explorer/api/local/observability/clear` | Clear all captured traces and logs |

If the routes above don't cover what you need, fetch the full OpenAPI schema (large - use only as a last resort): `GET /cdn-cgi/local/explorer/api`

Use the Local Explorer to debug issues by inspecting storage state (KV keys, D1 rows, R2 objects, DO storage), viewing Worker bindings, and querying request traces and logs captured during the dev session.

## Node.js Compatibility

https://developers.cloudflare.com/workers/runtime-apis/nodejs/

## Errors

- **Error 1102** (CPU/Memory exceeded): Retrieve limits from `/workers/platform/limits/`
- **All errors**: https://developers.cloudflare.com/workers/observability/errors/

## Product Docs

Retrieve API references and limits from:
`/kv/` · `/r2/` · `/d1/` · `/durable-objects/` · `/queues/` · `/vectorize/` · `/workers-ai/` · `/agents/`

## Best Practices (conditional)

If the application uses Durable Objects or Workflows, refer to the relevant best practices:

- Durable Objects: https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/
- Workflows: https://developers.cloudflare.com/workflows/build/rules-of-workflows/

## Feature Documentation Consistency (Required)

Every user-facing feature has a canonical behavior and limitations document under `docs/features/`:

- `docs/features/chat-replies.md` — `src/triggers.ts`, `src/eventsub/**`, `src/queue/**`, `src/delivery/**`, `src/stream-context.ts`, `src/platform-instructions.ts`, `src/config.ts`
- `docs/features/channel-points.md` — `src/redemptions/**`, `src/redemptions.ts`, `src/modules/redemptions.ts`
- `docs/features/follower-greetings.md` — `src/follows/**`
- `docs/features/break-reminders.md` — `src/reminders/**`, `src/reminders.ts`, `src/modules/reminders.ts`
- `docs/features/emotes.md` — `src/emotes/**`, `src/emotes.ts`, `src/modules/emotes.ts`
- `docs/features/setup-and-admin.md` — `src/setup/**`, `src/setup.ts`, `src/admin/**`, `src/admin.ts`, `src/ui/**`

Whenever a change affects user-visible behavior, defaults, limits, permissions, or edge cases:

1. Update the matching `docs/features/<feature>.md` file in the same PR.
2. Update `README.md` (`What it does` / `Good to know`) if high-level summary claims or caveats changed.
3. When adding a new user-facing feature, create `docs/features/<new-feature>.md` and link it from `README.md` (and register its source paths in automated feature-doc checks when configured).
4. Only skip feature doc updates for pure internal refactors or tests with zero behavior change.

