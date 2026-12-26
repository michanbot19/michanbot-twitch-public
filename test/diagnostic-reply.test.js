import test from "node:test";
import assert from "node:assert/strict";
import { handleAdminRequest } from "../src/admin/handlers.ts";
import {
  TWITCH_DIAGNOSTIC_REPLY_KEY,
  diagnosticDedupKey,
  formatDiagnosticFailureMessage,
  deliverDiagnosticFailure,
  isDiagnosticReplyEnabled,
  loadDiagnosticReplyFlag
} from "../src/delivery/diagnostic.ts";
import { deliverReply } from "../src/delivery/service.ts";
import { identity, identityEnv } from "./support/twitch-identity.js";

const ORIGIN = "https://twitch.example.workers.dev";
const ADMIN_TOKEN = "super-secret-admin-passphrase-123456";

function createMockKv(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    async get(key, type) {
      const value = store.has(key) ? store.get(key) : null;
      if (value === null) return null;
      if (type === "json") return typeof value === "string" ? JSON.parse(value) : value;
      return typeof value === "string" ? value : JSON.stringify(value);
    },
    async put(key, value) {
      store.set(key, String(value));
    }
  };
}

function createMockDedupDb() {
  const rows = new Map();
  return {
    rows,
    prepare(sql) {
      return {
        args: [],
        bind(...args) {
          this.args = args;
          return this;
        },
        async run() {
          if (/INSERT/i.test(sql)) {
            rows.set(this.args[0], this.args[1]);
          }
          return { success: true };
        },
        async all() {
          if (/SELECT/i.test(sql)) {
            const keys = this.args.slice(0, -1);
            const now = this.args[this.args.length - 1];
            const found = keys
              .filter((k) => rows.has(k) && rows.get(k) >= now)
              .map((k) => ({ dedup_key: k }));
            return { results: found };
          }
          return { results: [] };
        }
      };
    }
  };
}

function createAdminEnv(overrides = {}) {
  return {
    ...identityEnv,
    ADMIN_TOKEN,
    TWITCH_CLIENT_ID: "test-client-id",
    TWITCH_CLIENT_SECRET: "test-client-secret",
    TWITCH_EVENTSUB_SECRET: "eventsub-signing-secret-123456",
    TWITCH_CONFIG: createMockKv({ instructions: "Be friendly." }),
    MICHANBOT_TOKENS: createMockKv({
      bot_oauth: JSON.stringify({
        access_token: "bot-oauth-token",
        expires_at: Date.now() + 600_000,
        scope: ["user:bot", "user:write:chat", "user:read:chat"]
      })
    }),
    TWITCH_REMINDERS_DB: createMockDedupDb(),
    ...overrides
  };
}

async function unlockAdmin(env) {
  const res = await handleAdminRequest(
    new Request(`${ORIGIN}/admin/api/unlock`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "michanbot-admin",
        Origin: ORIGIN
      },
      body: JSON.stringify({ token: ADMIN_TOKEN })
    }),
    new URL(`${ORIGIN}/admin/api/unlock`),
    env
  );
  assert.equal(res.status, 200);
  return (res.headers.get("Set-Cookie") || "").split(";")[0];
}

async function authedRequest(env, path, method = "GET", cookie, body, requestFn) {
  const headers = { Cookie: cookie };
  if (method !== "GET") {
    headers["Content-Type"] = "application/json";
    headers["X-Requested-With"] = "michanbot-admin";
    headers.Origin = ORIGIN;
  }
  return handleAdminRequest(
    new Request(`${ORIGIN}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined
    }),
    new URL(`${ORIGIN}${path}`),
    env,
    requestFn
  );
}

test("Developer Diagnostic Reply admin API defaults OFF, validates input, persists to KV, and respects Core master switch", async () => {
  const env = createAdminEnv();
  const cookie = await unlockAdmin(env);

  // Unauthenticated and missing-CSRF requests are rejected.
  const unauth = await handleAdminRequest(
    new Request(`${ORIGIN}/admin/api/developer/diagnostic-reply`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "X-Requested-With": "michanbot-admin" },
      body: JSON.stringify({ enabled: true })
    }),
    new URL(`${ORIGIN}/admin/api/developer/diagnostic-reply`),
    env
  );
  assert.equal(unauth.status, 401);

  const noCsrf = await handleAdminRequest(
    new Request(`${ORIGIN}/admin/api/developer/diagnostic-reply`, {
      method: "PUT",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: true })
    }),
    new URL(`${ORIGIN}/admin/api/developer/diagnostic-reply`),
    env
  );
  assert.equal(noCsrf.status, 403);

  const mockFetch = async () => Response.json({ access_token: "app-tok", data: [] });

  // Defaults to OFF in /admin/api/config.
  const initialCfg = await (await authedRequest(env, "/admin/api/config", "GET", cookie, undefined, mockFetch)).json();
  assert.deepEqual(initialCfg.developer, {
    diagnosticReply: { enabled: false, effectiveEnabled: false }
  });
  assert.equal(await loadDiagnosticReplyFlag(env), false);

  // Rejects non-boolean payloads.
  const bad = await authedRequest(env, "/admin/api/developer/diagnostic-reply", "PUT", cookie, { enabled: "yes" });
  assert.equal(bad.status, 400);

  // Toggling ON persists to KV and reflects in /admin/api/config.
  const onRes = await authedRequest(env, "/admin/api/developer/diagnostic-reply", "PUT", cookie, { enabled: true });
  assert.equal(onRes.status, 200);
  assert.deepEqual(await onRes.json(), { ok: true, enabled: true });
  assert.deepEqual(JSON.parse(env.TWITCH_CONFIG.store.get(TWITCH_DIAGNOSTIC_REPLY_KEY)), { enabled: true });
  assert.equal(await isDiagnosticReplyEnabled(env), true);

  const onCfg = await (await authedRequest(env, "/admin/api/config", "GET", cookie, undefined, mockFetch)).json();
  assert.deepEqual(onCfg.developer.diagnosticReply, { enabled: true, effectiveEnabled: true });

  // Turning Core OFF keeps saved flag true while effectiveEnabled becomes false.
  await authedRequest(env, "/admin/api/features/toggle", "POST", cookie, { featureId: "core", enabled: false });
  assert.equal(await loadDiagnosticReplyFlag(env), true);
  assert.equal(await isDiagnosticReplyEnabled(env), false);
  const coreOffCfg = await (await authedRequest(env, "/admin/api/config", "GET", cookie, undefined, mockFetch)).json();
  assert.deepEqual(coreOffCfg.developer.diagnosticReply, { enabled: true, effectiveEnabled: false });

  // Toggling Diagnostic Reply OFF persists cleanly.
  const offRes = await authedRequest(env, "/admin/api/developer/diagnostic-reply", "PUT", cookie, { enabled: false });
  assert.equal(offRes.status, 200);
  assert.deepEqual(await offRes.json(), { ok: true, enabled: false });
  assert.equal(await loadDiagnosticReplyFlag(env), false);
});

test("formatDiagnosticFailureMessage maps allowlisted reasons cleanly and never leaks secrets or raw payloads", () => {
  assert.match(
    formatDiagnosticFailureMessage({ stage: "rate_limit", reason: "user_rate_limit" }),
    /per-user rate limit/i
  );
  assert.match(
    formatDiagnosticFailureMessage({ stage: "rate_limit", reason: "channel_rate_limit" }),
    /channel rate limit/i
  );
  assert.match(
    formatDiagnosticFailureMessage({ stage: "generation", reason: "daily_quota_exhausted" }),
    /daily quota exhausted/i
  );
  assert.match(
    formatDiagnosticFailureMessage({ stage: "generation", reason: "gemini_rate_limit" }),
    /429/
  );
  assert.match(
    formatDiagnosticFailureMessage({ stage: "generation", reason: "gemini_empty_response" }),
    /empty or filtered/i
  );
  assert.match(
    formatDiagnosticFailureMessage({ stage: "generation", reason: "non_retryable_gemini_error", status: 403 }),
    /HTTP 403/
  );
  assert.match(
    formatDiagnosticFailureMessage({ stage: "context", reason: "context_authorization_failed" }),
    /rejected the message context/i
  );
  assert.match(
    formatDiagnosticFailureMessage({ stage: "delivery", reason: "delivery_failure", status: 502 }),
    /Could not send reply to Twitch \(HTTP 502\)/
  );

  // Configuration errors extract only safe ALL_CAPS env var names, never secret values or prompt text.
  const cfgMsg = formatDiagnosticFailureMessage({
    stage: "configuration",
    reason: "configuration_failed",
    detail: "Missing GEMINI_API_KEY (got AIzaSySuperSecretValue123456) and BOT_LOGIN with secret-persona-prompt"
  });
  assert.match(cfgMsg, /GEMINI_API_KEY, BOT_LOGIN/);
  assert.doesNotMatch(cfgMsg, /AIzaSySuperSecretValue|secret-persona-prompt/);

  // Arbitrary generation details never echo secrets or prompts.
  const genMsg = formatDiagnosticFailureMessage({
    stage: "generation",
    reason: "generation_failure",
    detail: "Bearer super-secret-oauth-token failed against raw-private-persona"
  });
  assert.equal(genMsg, "[Diagnostic] Could not reply: reply generation failed.");
  assert.doesNotMatch(genMsg, /super-secret-oauth-token|raw-private-persona/);

  // Known safe hints for instructions/persona are surfaced cleanly.
  assert.match(
    formatDiagnosticFailureMessage({
      stage: "generation",
      reason: "generation_failure",
      detail: "Twitch instructions are missing in TWITCH_CONFIG"
    }),
    /Twitch instructions are missing/
  );
});

test("deliverDiagnosticFailure stays silent when OFF or Core OFF, deduplicates retries without blocking deliverReply, and never throws", async () => {
  const originalFetch = globalThis.fetch;
  const sentMessages = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("/helix/chat/messages")) {
      sentMessages.push(JSON.parse(init.body));
      return Response.json({ data: [{ message_id: `tw-diag-${sentMessages.length}`, is_sent: true }] });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    const req = {
      platform: "twitch",
      channelId: identity.broadcasterId,
      userId: "viewer-42",
      username: "viewer42",
      messageId: "msg-diag-1",
      stage: "generation",
      reason: "gemini_rate_limit",
      retryable: true
    };

    // 1. Default OFF: skips without touching Twitch.
    const envOff = createAdminEnv();
    assert.deepEqual(await deliverDiagnosticFailure(envOff, req), {
      delivered: false,
      skipped: true,
      reason: "disabled"
    });
    assert.equal(sentMessages.length, 0);

    // 2. Core OFF + Diagnostic Reply ON: skips without touching Twitch.
    const envCoreOff = createAdminEnv({
      TWITCH_CONFIG: createMockKv({
        features: JSON.stringify({ core: { enabled: false } }),
        [TWITCH_DIAGNOSTIC_REPLY_KEY]: JSON.stringify({ enabled: true })
      })
    });
    assert.deepEqual(await deliverDiagnosticFailure(envCoreOff, req), {
      delivered: false,
      skipped: true,
      reason: "disabled"
    });
    assert.equal(sentMessages.length, 0);

    // 3. Enabled: posts once, writes separate diag: dedup key, skips duplicate retries, and does NOT block deliverReply.
    const envOn = createAdminEnv({
      TWITCH_CONFIG: createMockKv({
        [TWITCH_DIAGNOSTIC_REPLY_KEY]: JSON.stringify({ enabled: true })
      })
    });

    const first = await deliverDiagnosticFailure(envOn, req);
    assert.deepEqual(first, { delivered: true, twitchMessageId: "tw-diag-1" });
    assert.equal(sentMessages.length, 1);
    assert.equal(sentMessages[0].message, "@viewer42 [Diagnostic] Could not reply: Gemini rate limited (HTTP 429).");
    assert.equal(envOn.TWITCH_REMINDERS_DB.rows.has(diagnosticDedupKey(identity.broadcasterId, "msg-diag-1")), true);

    // Retry for the same messageId is skipped by diag dedup.
    const retry = await deliverDiagnosticFailure(envOn, req);
    assert.deepEqual(retry, { delivered: false, skipped: true, reason: "already_sent" });
    assert.equal(sentMessages.length, 1);

    // If the actual reply succeeds on retry, deliverReply still delivers because diag: and sent: keys are separate.
    const realReply = await deliverReply(envOn, {
      platform: "twitch",
      channelId: identity.broadcasterId,
      userId: "viewer-42",
      username: "viewer42",
      messageId: "msg-diag-1",
      text: "Hello after retry!"
    });
    assert.equal(realReply.delivered, true);
    assert.equal(realReply.duplicate, false);
    assert.equal(sentMessages.length, 2);
    assert.equal(sentMessages[1].message, "@viewer42 Hello after retry!");

    // 4. Invalid request is safely skipped.
    const invalid = await deliverDiagnosticFailure(envOn, { ...req, channelId: "999999999", messageId: "msg-diag-bad" });
    assert.deepEqual(invalid, { delivered: false, skipped: true, reason: "invalid_request" });

    // 5. Twitch send failure is swallowed cleanly without throwing to Brain.
    globalThis.fetch = async () => new Response("Twitch outage", { status: 500 });
    const failed = await deliverDiagnosticFailure(envOn, { ...req, messageId: "msg-diag-fail" });
    assert.deepEqual(failed, { delivered: false, skipped: false, reason: "send_failed" });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
