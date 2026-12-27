import test from "node:test";
import assert from "node:assert/strict";
import { handleAdminRequest } from "../src/admin.ts";
import { identity, identityEnv } from "./support/twitch-identity.js";

const ADMIN_TOKEN = "super-secret-admin-passphrase-2026";
const ORIGIN = "https://my-bot-twitch.example.workers.dev";

function createMockKv(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    async get(key, type) {
      const val = store.get(key) ?? null;
      if (val === null) return null;
      return type === "json" ? JSON.parse(val) : val;
    },
    async put(key, value) {
      store.set(key, value);
    },
    async delete(key) {
      store.delete(key);
    }
  };
}

function createAdminEnv(overrides = {}) {
  return {
    ...identityEnv,
    ADMIN_TOKEN,
    SETUP_TOKEN: "setup-secret-never-leak",
    TWITCH_CLIENT_ID: "client-id-123",
    TWITCH_CLIENT_SECRET: "client-secret-never-leak",
    TWITCH_EVENTSUB_SECRET: "eventsub-signing-secret-never-leak",
    TWITCH_REDIRECT_URI: `${ORIGIN}/oauth/callback`,
    MODULE_DELIVERY: "twitch-api",
    MODULE_REMINDERS: "native",
    TWITCH_CONFIG: createMockKv({
      instructions: "SECRET_TWITCH_INSTRUCTIONS_DO_NOT_LEAK"
    }),
    MICHANBOT_TOKENS: createMockKv({
      bot_oauth: JSON.stringify({
        access_token: "bot-oauth-token-never-leak",
        refresh_token: "bot-refresh-token-never-leak",
        expires_at: Date.now() + 3600_000,
        scope: ["user:read:chat", "user:write:chat", "user:bot"]
      })
    }),
    TWITCH_REMINDERS_DB: {
      prepare() {
        return {
          bind() { return this; },
          async run() { return { meta: { changes: 0 } }; },
          async all() { return { results: [{ 1: 1 }] }; }
        };
      }
    },
    MICHANBOT_QUEUE: { async send() {} },
    MICHANBOT_BRAIN: {
      async generateText() { return { text: "ok", model: "gemini-primary" }; },
      async getHealthDiagnostics() {
        return {
          ok: true,
          checkedAt: Date.now(),
          botLogin: identity.botLogin,
          defaultLanguage: "English",
          models: [
            { model: "gemini-primary", role: "primary", status: "ready", resumeAt: null },
            { model: "gemini-fallback", role: "fallback", status: "ready", resumeAt: null }
          ],
          checks: [
            { id: "brain_env", label: "Brain Configuration & Secrets", status: "ok", summary: "Configured." },
            { id: "brain_core_persona", label: "Core Personality (Brain KV)", status: "ok", summary: "Loaded." },
            { id: "brain_gemini_quota", label: "Gemini Models & Quota Status", status: "ok", summary: "Ready." },
            { id: "brain_memory_db", label: "Chat Memory Database (D1)", status: "ok", summary: "Reachable." }
          ]
        };
      },
      async diagnoseTwitchReply(input) {
        return {
          ok: true,
          failedStage: null,
          reason: "Bot replied in Twitch chat using gemini-primary.",
          replyText: "Hi streamer! Loud and clear!",
          model: "gemini-primary",
          delivered: true,
          duplicate: false,
          twitchMessageId: "tw-sent-123",
          botLogin: identity.botLogin,
          totalDurationMs: 420,
          modelAttempts: [{ model: "gemini-primary", outcome: "success", status: 200 }],
          steps: [
            { id: "brain_config", label: "Brain Configuration & Bindings", status: "ok", summary: "Configured." },
            { id: "mention_gate", label: "Message & Mention Gate", status: "ok", summary: "Matched mention." },
            { id: "rate_limit", label: "Rate Limits", status: "ok", summary: "Within limits." },
            { id: "context_assembly", label: "Context & Personality Assembly", status: "ok", summary: "Loaded." },
            { id: "gemini_generation", label: "Gemini AI Reply Generation", status: "ok", summary: "Generated with gemini-primary." },
            { id: "twitch_delivery", label: "Twitch Chat Delivery", status: "ok", summary: "Delivered to Twitch chat." }
          ]
        };
      }
    },
    ...overrides
  };
}

function createDebugFetch(options = {}) {
  const subs = options.subs ?? [
    {
      id: "sub-chat-1",
      type: "channel.chat.message",
      version: "1",
      status: "enabled",
      condition: {
        broadcaster_user_id: identity.broadcasterId,
        user_id: identity.botId
      },
      transport: {
        method: "webhook",
        callback: `${ORIGIN}/twitch`
      }
    }
  ];

  return async (url) => {
    const u = String(url);
    if (u.startsWith("https://id.twitch.tv/oauth2/validate")) {
      if (options.validateStatus && options.validateStatus !== 200) {
        return Response.json({ status: options.validateStatus, message: "invalid access token" }, { status: options.validateStatus });
      }
      return Response.json(options.validateBody ?? {
        client_id: "client-id-123",
        login: identity.botLogin,
        user_id: identity.botId,
        scopes: ["user:read:chat", "user:write:chat", "user:bot"],
        expires_in: 3600
      });
    }
    if (u.startsWith("https://id.twitch.tv/oauth2/token")) {
      return Response.json({ access_token: "app-token-never-leak" });
    }
    if (u.startsWith("https://api.twitch.tv/helix/eventsub/subscriptions")) {
      return Response.json({ data: subs });
    }
    return new Response("not mocked", { status: 404 });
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
  const cookieHeader = res.headers.get("Set-Cookie");
  assert.ok(cookieHeader);
  return cookieHeader.split(";")[0];
}

async function authedRequest(env, path, method, cookie, body, fetchFn) {
  const headers = { Cookie: cookie };
  if (method !== "GET" && method !== "HEAD") {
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
    fetchFn
  );
}

test("Debug endpoints enforce admin auth and CSRF protection, and /admin HTML renders valid Debug tab JS", async () => {
  const env = createAdminEnv();

  // Unauthenticated requests rejected
  const unauthHealth = await handleAdminRequest(
    new Request(`${ORIGIN}/admin/api/debug/health`, { method: "GET" }),
    new URL(`${ORIGIN}/admin/api/debug/health`),
    env,
    createDebugFetch()
  );
  assert.equal(unauthHealth.status, 401);

  const cookie = await unlockAdmin(env);

  // POST without CSRF header rejected
  const noCsrf = await handleAdminRequest(
    new Request(`${ORIGIN}/admin/api/debug/test-reply`, {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({})
    }),
    new URL(`${ORIGIN}/admin/api/debug/test-reply`),
    env,
    createDebugFetch()
  );
  assert.equal(noCsrf.status, 403);

  // Rendered /admin HTML includes merged Developer tab (Diagnostic Reply switch only, no text field) and valid inline script
  const pageRes = await authedRequest(env, "/admin", "GET", cookie, undefined, createDebugFetch());
  assert.equal(pageRes.status, 200);
  const html = await pageRes.text();
  assert.match(html, /data-tab="developer"/);
  assert.match(html, /id="panel-developer"/);
  assert.match(html, /id="diagnostic-reply-switch"/);
  assert.match(html, /\/admin\/api\/developer\/diagnostic-reply/);
  assert.doesNotMatch(html, /id="debug-test-message"|id="panel-debug"/);

  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch, "expected inline admin script");
  assert.doesNotThrow(() => new Function(scriptMatch[1]), "inline admin script must parse cleanly");
});

test("GET /admin/api/debug/health reports healthy Twitch + Brain status without leaking secrets", async () => {
  const env = createAdminEnv();
  const cookie = await unlockAdmin(env);
  const res = await authedRequest(env, "/admin/api/debug/health", "GET", cookie, undefined, createDebugFetch());
  assert.equal(res.status, 200);
  const report = await res.json();

  assert.equal(report.ok, true);
  assert.equal(report.chatEventSubActive, true);
  assert.equal(report.counts.fail, 0);
  assert.equal(report.counts.warn, 0);
  assert.equal(report.models.length, 2);
  assert.ok(report.twitchChecks.every(c => c.status === "ok"));
  assert.ok(report.brainChecks.every(c => c.status === "ok"));

  const raw = JSON.stringify(report);
  for (const secret of [
    "bot-oauth-token-never-leak",
    "bot-refresh-token-never-leak",
    "client-secret-never-leak",
    "eventsub-signing-secret-never-leak",
    "app-token-never-leak",
    "SECRET_TWITCH_INSTRUCTIONS_DO_NOT_LEAK"
  ]) {
    assert.equal(raw.includes(secret), false, `secret must not leak: ${secret}`);
  }
});

test("GET /admin/api/debug/health catches wrong bot OAuth account, revoked EventSub, and Twitch↔Brain BOT_LOGIN mismatch", async () => {
  const env = createAdminEnv({
    MICHANBOT_BRAIN: {
      async generateText() { return { text: "ok", model: "m" }; },
      async getHealthDiagnostics() {
        return {
          ok: true,
          checkedAt: Date.now(),
          botLogin: "wrong_brain_bot",
          defaultLanguage: "English",
          models: [],
          checks: []
        };
      }
    }
  });
  const cookie = await unlockAdmin(env);
  const fetchFn = createDebugFetch({
    // Token belongs to broadcaster instead of bot!
    validateBody: {
      client_id: "client-id-123",
      login: identity.broadcasterLogin,
      user_id: identity.broadcasterId,
      scopes: ["user:read:chat", "user:write:chat", "user:bot"]
    },
    subs: [
      {
        id: "sub-revoked",
        type: "channel.chat.message",
        version: "1",
        status: "authorization_revoked",
        condition: {
          broadcaster_user_id: identity.broadcasterId,
          user_id: identity.botId
        },
        transport: { method: "webhook", callback: `${ORIGIN}/twitch` }
      }
    ]
  });

  const res = await authedRequest(env, "/admin/api/debug/health", "GET", cookie, undefined, fetchFn);
  assert.equal(res.status, 200);
  const report = await res.json();

  assert.equal(report.ok, false);
  assert.equal(report.chatEventSubActive, false);

  const twitchById = Object.fromEntries(report.twitchChecks.map(c => [c.id, c]));
  assert.equal(twitchById.twitch_bot_oauth.status, "fail");
  assert.match(twitchById.twitch_bot_oauth.summary, new RegExp(`@${identity.broadcasterLogin}`));
  assert.match(twitchById.twitch_bot_oauth.fix, /Incognito/i);

  assert.equal(twitchById.twitch_eventsub.status, "fail");
  assert.match(twitchById.twitch_eventsub.summary, /revoked/i);

  const brainById = Object.fromEntries(report.brainChecks.map(c => [c.id, c]));
  assert.equal(brainById.brain_bot_login_match.status, "fail");
  assert.match(brainById.brain_bot_login_match.summary, /wrong_brain_bot/);
  assert.match(brainById.brain_bot_login_match.summary, new RegExp(identity.botLogin));
});

test("GET /admin/api/debug/health flags outdated EventSub account condition and missing OAuth chat scopes", async () => {
  const env = createAdminEnv({
    MICHANBOT_BRAIN: {
      async generateText() { return { text: "ok", model: "m" }; }
      // Simulates older Brain Worker without getHealthDiagnostics RPC
    }
  });
  const cookie = await unlockAdmin(env);
  const fetchFn = createDebugFetch({
    validateBody: {
      client_id: "client-id-123",
      login: identity.botLogin,
      user_id: identity.botId,
      scopes: ["user:read:chat"]
    },
    subs: [
      {
        id: "sub-old-bot",
        type: "channel.chat.message",
        version: "1",
        status: "enabled",
        condition: {
          broadcaster_user_id: identity.broadcasterId,
          user_id: "999999999"
        },
        transport: { method: "webhook", callback: `${ORIGIN}/twitch` }
      }
    ]
  });

  const res = await authedRequest(env, "/admin/api/debug/health", "GET", cookie, undefined, fetchFn);
  const report = await res.json();
  const twitchById = Object.fromEntries(report.twitchChecks.map(c => [c.id, c]));
  const brainById = Object.fromEntries(report.brainChecks.map(c => [c.id, c]));

  assert.equal(twitchById.twitch_bot_oauth.status, "fail");
  assert.match(twitchById.twitch_bot_oauth.summary, /user:write:chat/);
  assert.equal(twitchById.twitch_eventsub.status, "fail");
  assert.match(twitchById.twitch_eventsub.summary, /different broadcaster\/bot ID/i);
  assert.equal(brainById.brain_connection.status, "warn");
  assert.match(brainById.brain_connection.summary, /does not support live diagnostics yet/i);
});

test("POST /admin/api/debug/test-reply runs full end-to-end test, attaches emote context, and warns when EventSub is inactive", async () => {
  const receivedInputs = [];
  const env = createAdminEnv({
    TWITCH_CONFIG: createMockKv({
      instructions: "Friendly Twitch bot instructions",
      emotes: JSON.stringify({ sampleWave: "waving hello" })
    }),
    MICHANBOT_BRAIN: {
      async generateText() { return { text: "ok", model: "m" }; },
      async diagnoseTwitchReply(input) {
        receivedInputs.push(input);
        return {
          ok: true,
          failedStage: null,
          reason: "Bot replied in Twitch chat using gemini-primary.",
          replyText: "Hey there! Test succeeded!",
          model: "gemini-primary",
          delivered: true,
          duplicate: false,
          twitchMessageId: "helix-id-99",
          botLogin: identity.botLogin,
          totalDurationMs: 250,
          modelAttempts: [],
          steps: [
            { id: "twitch_delivery", label: "Twitch Chat Delivery", status: "ok", summary: "Delivered reply to live Twitch chat." }
          ]
        };
      }
    }
  });
  const cookie = await unlockAdmin(env);

  const res = await authedRequest(
    env,
    "/admin/api/debug/test-reply",
    "POST",
    cookie,
    { message: `@${identity.botLogin} sampleWave testing!` },
    createDebugFetch({ subs: [] })
  );
  assert.equal(res.status, 200);
  const result = await res.json();

  assert.equal(result.ok, true);
  assert.equal(result.delivered, true);
  assert.equal(result.replyText, "Hey there! Test succeeded!");
  assert.equal(result.model, "gemini-primary");
  assert.equal(result.twitchMessageId, "helix-id-99");
  assert.ok(result.chatEventSubWarning, "should warn when inbound Chat EventSub is missing");
  assert.match(result.chatEventSubWarning, /channel\.chat\.message/);

  assert.equal(receivedInputs.length, 1);
  assert.equal(receivedInputs[0].botLogin, identity.botLogin);
  assert.equal(receivedInputs[0].skipDelivery, true);
  assert.ok(Array.isArray(receivedInputs[0].platformContextEntries));
  assert.equal(receivedInputs[0].platformContextEntries[0].type, "platform_instructions");
  assert.equal(receivedInputs[0].message.username, identity.broadcasterLogin);
  assert.equal(receivedInputs[0].message.channelId, identity.broadcasterId);
  assert.match(receivedInputs[0].message.supplementaryContext || "", /sampleWave/);
});

test("POST /admin/api/debug/test-reply delivers locally when Brain returns readyForDelivery and classifies Twitch drop reasons", async () => {
  const env = createAdminEnv({
    TWITCH_REMINDERS_DB: {
      prepare(sql) {
        return {
          bind() { return this; },
          async run() { return { meta: { changes: 0 } }; },
          async all() {
            return sql.includes("SELECT 1") ? { results: [{ 1: 1 }] } : { results: [] };
          }
        };
      }
    },
    BRAIN_SERVICE: {
      async generateText() { return { text: "ok", model: "m" }; },
      async diagnoseTwitchReply() {
        return {
          ok: true,
          failedStage: null,
          reason: "Generated reply with gemini-primary (ready for Twitch chat delivery).",
          replyText: "Hello from one-way Brain!",
          model: "gemini-primary",
          delivered: false,
          readyForDelivery: true,
          twitchMessageId: null,
          botLogin: identity.botLogin,
          totalDurationMs: 120,
          modelAttempts: [],
          steps: [
            { id: "gemini_generation", label: "Gemini AI Reply Generation", status: "ok", summary: "Generated with gemini-primary." }
          ]
        };
      }
    }
  });
  delete env.MICHANBOT_BRAIN;

  const oldFetch = globalThis.fetch;
  let mode = "ok";
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.startsWith("https://api.twitch.tv/helix/chat/messages")) {
      if (mode === "ok") {
        return Response.json({ data: [{ is_sent: true, message_id: "local-tw-77" }] });
      }
      return Response.json({ data: [{ is_sent: false, drop_reason: { code: "msg_banned", message: "banned" } }] });
    }
    return createDebugFetch()(url);
  };

  try {
    const cookie = await unlockAdmin(env);
    const okRes = await authedRequest(env, "/admin/api/debug/test-reply", "POST", cookie, {}, createDebugFetch());
    const okData = await okRes.json();
    assert.equal(okData.ok, true);
    assert.equal(okData.delivered, true);
    assert.equal(okData.twitchMessageId, "local-tw-77");
    assert.equal(okData.replyText, "Hello from one-way Brain!");
    assert.equal(okData.steps.at(-1).id, "twitch_delivery");
    assert.equal(okData.steps.at(-1).status, "ok");

    mode = "drop";
    const dropRes = await authedRequest(env, "/admin/api/debug/test-reply", "POST", cookie, {}, createDebugFetch());
    const dropData = await dropRes.json();
    assert.equal(dropData.ok, false);
    assert.equal(dropData.failedStage, "twitch_delivery");
    assert.equal(dropData.delivered, false);
    assert.match(dropData.reason, /dropped the chat message/i);
    assert.match(dropData.fix, /\/mod/i);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test("POST /admin/api/debug/test-reply fails cleanly at Twitch preflight when instructions are missing and when Brain RPC is missing", async () => {
  // 1. Missing instructions in TWITCH_CONFIG
  const missingInstEnv = createAdminEnv({
    TWITCH_CONFIG: createMockKv({})
  });
  const cookie1 = await unlockAdmin(missingInstEnv);
  const res1 = await authedRequest(missingInstEnv, "/admin/api/debug/test-reply", "POST", cookie1, {}, createDebugFetch());
  const data1 = await res1.json();
  assert.equal(data1.ok, false);
  assert.equal(data1.failedStage, "twitch_preflight");
  assert.match(data1.fix, /Platform Instructions/i);

  // 2. Brain Worker not updated yet (missing diagnoseTwitchReply)
  const oldBrainEnv = createAdminEnv({
    MICHANBOT_BRAIN: {
      async generateText() { return { text: "ok", model: "m" }; }
    }
  });
  const cookie2 = await unlockAdmin(oldBrainEnv);
  const res2 = await authedRequest(oldBrainEnv, "/admin/api/debug/test-reply", "POST", cookie2, {}, createDebugFetch());
  const data2 = await res2.json();
  assert.equal(data2.ok, false);
  assert.equal(data2.failedStage, "brain_rpc");
  assert.match(data2.fix, /Brain Worker/i);
});

test("Debug diagnostics report Core master switch OFF as a failure and Mention Replies OFF as a warning", async () => {
  const coreOffEnv = createAdminEnv({
    TWITCH_CONFIG: createMockKv({
      instructions: "Be friendly.",
      features: JSON.stringify({ core: { enabled: false } })
    })
  });
  const cookie1 = await unlockAdmin(coreOffEnv);
  const health1 = await (await authedRequest(coreOffEnv, "/admin/api/debug/health", "GET", cookie1, undefined, createDebugFetch())).json();
  assert.equal(health1.ok, false);
  const coreCheck = health1.twitchChecks.find(c => c.id === "twitch_core_switch");
  assert.equal(coreCheck?.status, "fail");
  assert.match(coreCheck?.summary || "", /Core master kill switch is turned off/i);

  const testReply1 = await (await authedRequest(coreOffEnv, "/admin/api/debug/test-reply", "POST", cookie1, {}, createDebugFetch())).json();
  assert.equal(testReply1.ok, false);
  assert.equal(testReply1.failedStage, "twitch_preflight");
  assert.match(testReply1.reason, /Core master kill switch is turned off/i);

  const mentionsOffEnv = createAdminEnv({
    TWITCH_CONFIG: createMockKv({
      instructions: "Be friendly.",
      features: JSON.stringify({ mentions: { enabled: false } })
    })
  });
  const cookie2 = await unlockAdmin(mentionsOffEnv);
  const health2 = await (await authedRequest(mentionsOffEnv, "/admin/api/debug/health", "GET", cookie2, undefined, createDebugFetch())).json();
  assert.equal(health2.ok, true);
  assert.equal(health2.counts.warn, 1);
  const mentionsCheck = health2.twitchChecks.find(c => c.id === "twitch_mentions_switch");
  assert.equal(mentionsCheck?.status, "warn");
  assert.match(mentionsCheck?.summary || "", /Mention Replies is turned off/i);
});

