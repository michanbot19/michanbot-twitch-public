import test from "node:test";
import assert from "node:assert/strict";
import { handleSetupRequest, isSetupAvailable } from "../src/setup.ts";
import { resolveEffectiveEnv, TWITCH_IDENTITY_KV_KEY, TWITCH_REDIRECT_URI_KV_KEY } from "../src/config/identity.ts";
import { renderSetupWizardHtml } from "../src/ui/setup/page.ts";

const SETUP_TOKEN = "super-secret-setup-passphrase-2026";
const ORIGIN = "https://my-bot-twitch.example.workers.dev";

function createMockD1() {
  const rows = new Map();
  return {
    rows,
    prepare(sql) {
      let bound = [];
      return {
        bind(...args) {
          bound = args;
          return this;
        },
        async run() {
          if (sql.includes("INSERT OR REPLACE INTO twitch_setup_state")) {
            rows.set(bound[0], { state_key: bound[0], state_value: "1", updated_at: bound[1] });
          }
          return { meta: { changes: 1 } };
        },
        async all() {
          if (sql.includes("FROM twitch_setup_state")) {
            const row = rows.get(bound[0]);
            return { results: row ? [row] : [] };
          }
          return { results: [] };
        }
      };
    }
  };
}

function createMockKv(initial = {}) {
  const store = new Map(Object.entries(initial));
  let reads = 0;
  return {
    store,
    get readCount() { return reads; },
    async get(key, type) {
      reads += 1;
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

function createSetupEnv(overrides = {}) {
  return {
    SETUP_TOKEN,
    TWITCH_CLIENT_ID: "client-id-123",
    TWITCH_CLIENT_SECRET: "client-secret-xyz",
    TWITCH_EVENTSUB_SECRET: "eventsub-signing-secret-1234567890",
    TWITCH_BROADCASTER_ID: "",
    TWITCH_BROADCASTER_LOGIN: "",
    TWITCH_BOT_ID: "",
    TWITCH_BOT_LOGIN: "",
    TWITCH_REDIRECT_URI: "",
    TWITCH_CONFIG: createMockKv(),
    TWITCH_TOKENS: createMockKv(),
    TWITCH_REMINDERS_DB: createMockD1(),
    REPLY_QUEUE: { async send() {} },
    BRAIN_SERVICE: { async generateText() { return { text: "ok", model: "test" }; } },
    ...overrides
  };
}

function extractCookiePair(response) {
  const header = response.headers.get("Set-Cookie") || "";
  return header.split(";")[0];
}

async function unlockSession(env, token = SETUP_TOKEN) {
  const url = new URL(`${ORIGIN}/setup/api/unlock`);
  const req = new Request(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Requested-With": "michanbot-setup",
      Origin: ORIGIN
    },
    body: JSON.stringify({ token })
  });
  return handleSetupRequest(req, url, env);
}

test("/setup fails closed (404) when SETUP_TOKEN is absent, too short, or D1 is unavailable", async () => {
  for (const env of [
    createSetupEnv({ SETUP_TOKEN: undefined }),
    createSetupEnv({ SETUP_TOKEN: "too-short" }),
    createSetupEnv({ TWITCH_REMINDERS_DB: undefined })
  ]) {
    assert.equal(await isSetupAvailable(env), false);
    const url = new URL(`${ORIGIN}/setup`);
    const res = await handleSetupRequest(new Request(url), url, env);
    assert.equal(res.status, 404);
  }
});

test("/setup requires valid SETUP_TOKEN, enforces CSRF, sets HttpOnly Secure cookie, and rejects tampered cookies", async () => {
  const env = createSetupEnv();

  // Unauthenticated GET /setup shows unlock form with strict security headers.
  const pageUrl = new URL(`${ORIGIN}/setup`);
  const unlockPage = await handleSetupRequest(new Request(pageUrl), pageUrl, env);
  assert.equal(unlockPage.status, 200);
  assert.equal(unlockPage.headers.get("Cache-Control"), "no-store");
  assert.equal(unlockPage.headers.get("X-Frame-Options"), "DENY");
  assert.match(unlockPage.headers.get("Content-Security-Policy") || "", /frame-ancestors 'none'/);
  const unlockHtml = await unlockPage.text();
  assert.match(unlockHtml, /Twitch Bot Setup/);
  assert.match(unlockHtml, /Unlock Setup Wizard/);
  assert.doesNotMatch(unlockHtml, /MiChanBot/);

  // Unauthenticated status API returns 401.
  const statusUrl = new URL(`${ORIGIN}/setup/api/status`);
  const unauthStatus = await handleSetupRequest(new Request(statusUrl), statusUrl, env);
  assert.equal(unauthStatus.status, 401);

  // Missing CSRF header returns 403.
  const noCsrf = await handleSetupRequest(
    new Request(`${ORIGIN}/setup/api/unlock`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: SETUP_TOKEN })
    }),
    new URL(`${ORIGIN}/setup/api/unlock`),
    env
  );
  assert.equal(noCsrf.status, 403);

  // Wrong token returns 401.
  const wrongToken = await unlockSession(env, "wrong-setup-passphrase-1234567890");
  assert.equal(wrongToken.status, 401);

  // Valid token issues HttpOnly Secure cookie and unlocks the wizard.
  const ok = await unlockSession(env);
  assert.equal(ok.status, 200);
  const setCookie = ok.headers.get("Set-Cookie") || "";
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /Secure/);
  assert.match(setCookie, /SameSite=Lax/);
  assert.match(setCookie, /Path=\/setup/);

  const cookie = extractCookiePair(ok);
  const wizardPage = await handleSetupRequest(
    new Request(pageUrl, { headers: { Cookie: cookie } }),
    pageUrl,
    env
  );
  assert.equal(wizardPage.status, 200);
  const wizardHtml = await wizardPage.text();
  assert.match(wizardHtml, /Twitch Bot Setup Wizard/);
  assert.doesNotMatch(wizardHtml, /MiChanBot/);
  assert.match(wizardHtml, /id="refresh-oauth-btn"/);
  assert.match(wizardHtml, /id="oauth-msg"/);
  assert.match(wizardHtml, /visibilitychange/);
  assert.match(wizardHtml, /window\.addEventListener\("focus"/);
  const wizardScript = wizardHtml.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(wizardScript);
  assert.doesNotThrow(() => new Function(wizardScript), "setup wizard script must be valid JS");

  // Tampered cookie is rejected.
  const tamperedCookie = cookie.slice(0, -2) + (cookie.endsWith("ff") ? "00" : "ff");
  const tampered = await handleSetupRequest(
    new Request(statusUrl, { headers: { Cookie: tamperedCookie } }),
    statusUrl,
    env
  );
  assert.equal(tampered.status, 401);
});

test("full non-tech /setup flow resolves IDs via Helix, saves KV, registers EventSub, and self-destructs to 404 in D1", async () => {
  const env = createSetupEnv();
  const unlock = await unlockSession(env);
  const cookie = extractCookiePair(unlock);

  const createdSubs = [];
  const mockFetch = async (url, options = {}) => {
    const u = String(url);
    if (u.startsWith("https://id.twitch.tv/oauth2/token")) {
      return Response.json({ access_token: "app-access-token-secret" });
    }
    if (u.startsWith("https://api.twitch.tv/helix/users")) {
      return Response.json({
        data: [
          { id: "111111", login: "streamer_one" },
          { id: "222222", login: "helper_bot" }
        ]
      });
    }
    if (u === "https://api.twitch.tv/helix/eventsub/subscriptions" && (!options.method || options.method === "GET")) {
      return Response.json({ data: createdSubs });
    }
    if (u === "https://api.twitch.tv/helix/eventsub/subscriptions" && options.method === "POST") {
      const body = JSON.parse(options.body);
      const item = {
        id: `sub-${createdSubs.length + 1}`,
        type: body.type,
        version: body.version,
        status: "enabled",
        condition: body.condition,
        transport: body.transport
      };
      createdSubs.push(item);
      return Response.json({ data: [item] }, { status: 202 });
    }
    throw new Error(`unexpected fetch: ${u}`);
  };

  const authedPost = (path, payload) => {
    const url = new URL(`${ORIGIN}${path}`);
    return handleSetupRequest(
      new Request(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "michanbot-setup",
          Origin: ORIGIN,
          Cookie: cookie
        },
        body: JSON.stringify(payload)
      }),
      url,
      env,
      mockFetch
    );
  };

  // 1. Resolve & save Twitch accounts by username (handles leading @ and uppercase).
  const idRes = await authedPost("/setup/api/identity", {
    broadcasterLogin: "@Streamer_One",
    botLogin: "Helper_Bot"
  });
  assert.equal(idRes.status, 200);
  const idData = await idRes.json();
  assert.deepEqual(idData.identity, {
    broadcasterId: "111111",
    broadcasterLogin: "streamer_one",
    botId: "222222",
    botLogin: "helper_bot"
  });
  assert.equal(env.TWITCH_CONFIG.store.get(TWITCH_REDIRECT_URI_KV_KEY), `${ORIGIN}/oauth/callback`);

  // Verify resolveEffectiveEnv hydrates identity + redirect URI from KV.
  const effective = await resolveEffectiveEnv(env, new URL(`${ORIGIN}/`));
  assert.equal(effective.TWITCH_BROADCASTER_ID, "111111");
  assert.equal(effective.TWITCH_BOT_ID, "222222");
  assert.equal(effective.TWITCH_REDIRECT_URI, `${ORIGIN}/oauth/callback`);

  // 2. Save Twitch instructions to KV.
  const instRes = await authedPost("/setup/api/instructions", {
    instructions: "Be friendly and keep Twitch replies under 280 characters."
  });
  assert.equal(instRes.status, 200);
  assert.equal(env.TWITCH_CONFIG.store.get("instructions"), "Be friendly and keep Twitch replies under 280 characters.");

  // 3. Complete fails with 409 before Bot OAuth, Broadcaster OAuth, and Chat EventSub are complete.
  const prematureComplete = await authedPost("/setup/api/complete", { force: false });
  assert.equal(prematureComplete.status, 409);
  const prematureBody = await prematureComplete.json();
  assert.match(prematureBody.error, /Bot OAuth/);
  assert.match(prematureBody.error, /Main Streamer OAuth/);
  assert.match(prematureBody.error, /Chat EventSub/);

  // Simulate Bot OAuth completion in TWITCH_TOKENS KV.
  await env.TWITCH_TOKENS.put("bot_oauth", JSON.stringify({
    access_token: "bot-secret-access-token",
    refresh_token: "bot-secret-refresh-token",
    expires_at: Date.now() + 3600_000,
    scope: ["user:read:chat", "user:write:chat", "user:bot"]
  }));

  // Still fails with 409 without Broadcaster OAuth and enabled Chat EventSub.
  const missingBroadcasterAndSub = await authedPost("/setup/api/complete", { force: false });
  assert.equal(missingBroadcasterAndSub.status, 409);
  const missingBody1 = await missingBroadcasterAndSub.json();
  assert.doesNotMatch(missingBody1.error, /Bot OAuth/);
  assert.match(missingBody1.error, /Main Streamer OAuth/);
  assert.match(missingBody1.error, /Chat EventSub/);

  // Simulate Main Streamer OAuth grant metadata (no broadcaster token stored).
  await env.TWITCH_CONFIG.put("broadcaster_grants", JSON.stringify({
    "channel:bot": new Date().toISOString(),
    "channel:read:redemptions": new Date().toISOString()
  }));

  // Still fails with 409 before channel.chat.message EventSub is enabled.
  const missingSub = await authedPost("/setup/api/complete", { force: false });
  assert.equal(missingSub.status, 409);
  assert.match((await missingSub.json()).error, /Chat EventSub/);

  // 4. Register EventSub webhooks (chat + optional redemptions).
  const esRes = await authedPost("/setup/api/eventsub", { includeRedemptions: true });
  assert.equal(esRes.status, 200);
  const esData = await esRes.json();
  assert.equal(esData.subscriptions.length, 2);
  assert.equal(esData.subscriptions[0].type, "channel.chat.message");
  assert.equal(esData.subscriptions[1].type, "channel.channel_points_custom_reward_redemption.add");

  // Re-running EventSub registration reuses existing enabled subscriptions (idempotent).
  const esResAgain = await authedPost("/setup/api/eventsub", { includeRedemptions: true });
  assert.equal(esResAgain.status, 200);
  assert.equal(createdSubs.length, 2);

  // 5. Status API reports green state and NEVER leaks any secrets or tokens.
  const statusUrl = new URL(`${ORIGIN}/setup/api/status`);
  const statusRes = await handleSetupRequest(
    new Request(statusUrl, { headers: { Cookie: cookie } }),
    statusUrl,
    env,
    mockFetch
  );
  assert.equal(statusRes.status, 200);
  const statusText = await statusRes.text();
  assert.doesNotMatch(statusText, /client-secret-xyz|eventsub-signing-secret|bot-secret-access-token|bot-secret-refresh-token|app-access-token-secret|super-secret-setup-passphrase/);
  const statusJson = JSON.parse(statusText);
  assert.equal(statusJson.secrets.clientId, true);
  assert.equal(statusJson.secrets.eventSubSecretValidFormat, true);
  assert.equal(statusJson.identity.configured, true);
  assert.equal(statusJson.identity.editableInKv, true);
  assert.equal(statusJson.botOAuth.connected, true);
  assert.equal(statusJson.broadcasterOAuth.authorized, true);
  assert.equal(statusJson.eventsub.chatMessage.status, "enabled");

  // 6. Complete setup -> latches setup_completed in D1 and self-destructs /setup permanently.
  const completeRes = await authedPost("/setup/api/complete", { force: false });
  assert.equal(completeRes.status, 200);
  assert.deepEqual(await completeRes.json(), { ok: true, destroyed: true });
  assert.match(completeRes.headers.get("Set-Cookie") || "", /Max-Age=0/);

  // Every /setup route immediately returns 404 Not Found after self-destruct.
  assert.equal(await isSetupAvailable(env), false);
  for (const path of ["/setup", "/setup/", "/setup/api/status", "/setup/api/unlock"]) {
    const deadUrl = new URL(`${ORIGIN}${path}`);
    const deadRes = await handleSetupRequest(new Request(deadUrl, { headers: { Cookie: cookie } }), deadUrl, env, mockFetch);
    assert.equal(deadRes.status, 404, `expected 404 for ${path} after self-destruct`);
  }

  // Intentional recovery: clearing setup_completed in D1 re-arms /setup while SETUP_TOKEN is present.
  env.TWITCH_REMINDERS_DB.rows.delete("setup_completed");
  assert.equal(await isSetupAvailable(env), true);
});

test("/setup/api/complete allows explicit force override and /setup/api/identity rejects silent KV overwrite when Wrangler env vars control identity", async () => {
  const env = createSetupEnv({
    TWITCH_BROADCASTER_ID: "123",
    TWITCH_BROADCASTER_LOGIN: "env_channel",
    TWITCH_BOT_ID: "456",
    TWITCH_BOT_LOGIN: "env_bot",
    TWITCH_REDIRECT_URI: `${ORIGIN}/oauth/callback`
  });
  const unlock = await unlockSession(env);
  const cookie = extractCookiePair(unlock);

  const authedPost = (path, payload) => {
    const url = new URL(`${ORIGIN}${path}`);
    return handleSetupRequest(
      new Request(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "michanbot-setup",
          Origin: ORIGIN,
          Cookie: cookie
        },
        body: JSON.stringify(payload)
      }),
      url,
      env,
      async () => Response.json({ access_token: "app-tok", data: [] })
    );
  };

  // Attempting to overwrite Wrangler env identity via KV fails closed with 409.
  const idConflict = await authedPost("/setup/api/identity", {
    broadcasterLogin: "other_channel",
    botLogin: "other_bot"
  });
  assert.equal(idConflict.status, 409);
  assert.match((await idConflict.json()).error, /Wrangler environment variables/);
  assert.equal(env.TWITCH_CONFIG.store.has(TWITCH_IDENTITY_KV_KEY), false);

  // Explicit force: true still lets an operator intentionally lock /setup.
  const forced = await authedPost("/setup/api/complete", { force: true });
  assert.equal(forced.status, 200);
  assert.equal(await isSetupAvailable(env), false);
});

test("resolveEffectiveEnv skips KV completely when all identity vars and redirect URI are set in env", async () => {
  const kv = createMockKv({
    [TWITCH_IDENTITY_KV_KEY]: JSON.stringify({
      broadcasterId: "999",
      broadcasterLogin: "kv_channel",
      botId: "888",
      botLogin: "kv_bot"
    })
  });
  const env = createSetupEnv({
    TWITCH_BROADCASTER_ID: "123",
    TWITCH_BROADCASTER_LOGIN: "env_channel",
    TWITCH_BOT_ID: "456",
    TWITCH_BOT_LOGIN: "env_bot",
    TWITCH_REDIRECT_URI: "https://prod.example.workers.dev/oauth/callback",
    TWITCH_CONFIG: kv
  });
  const resolved = await resolveEffectiveEnv(env, new URL("https://prod.example.workers.dev/"));
  assert.strictEqual(resolved, env);
  assert.equal(kv.readCount, 0);
});

test("template placeholder vars from wrangler.example.jsonc are ignored in favor of live Worker origin and KV identity", async () => {
  const customOrigin = "https://alice-cool-bot.example.workers.dev";
  const env = createSetupEnv({
    TWITCH_BROADCASTER_ID: "REPLACE_WITH_BROADCASTER_NUMERIC_ID",
    TWITCH_BROADCASTER_LOGIN: "replace_with_channel_login",
    TWITCH_BOT_ID: "REPLACE_WITH_BOT_NUMERIC_ID",
    TWITCH_BOT_LOGIN: "replace_with_bot_login",
    TWITCH_REDIRECT_URI: "https://your-twitch-worker.your-subdomain.workers.dev/oauth/callback",
    TWITCH_CONFIG: createMockKv({
      [TWITCH_IDENTITY_KV_KEY]: JSON.stringify({
        broadcasterId: "555111",
        broadcasterLogin: "alice_live",
        botId: "555222",
        botLogin: "alice_bot"
      })
    })
  });

  const resolved = await resolveEffectiveEnv(env, new URL(`${customOrigin}/`));
  assert.equal(resolved.TWITCH_BROADCASTER_ID, "555111");
  assert.equal(resolved.TWITCH_BROADCASTER_LOGIN, "alice_live");
  assert.equal(resolved.TWITCH_BOT_ID, "555222");
  assert.equal(resolved.TWITCH_BOT_LOGIN, "alice_bot");
  assert.equal(resolved.TWITCH_REDIRECT_URI, `${customOrigin}/oauth/callback`);

  const unlockUrl = new URL(`${customOrigin}/setup/api/unlock`);
  const unlockRes = await handleSetupRequest(
    new Request(unlockUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "michanbot-setup",
        Origin: customOrigin
      },
      body: JSON.stringify({ token: SETUP_TOKEN })
    }),
    unlockUrl,
    env
  );
  const cookie = extractCookiePair(unlockRes);
  const statusUrl = new URL(`${customOrigin}/setup/api/status`);
  const statusRes = await handleSetupRequest(
    new Request(statusUrl, { headers: { Cookie: cookie } }),
    statusUrl,
    env,
    async () => Response.json({ access_token: "app-tok", data: [] })
  );
  assert.equal(statusRes.status, 200);
  const status = await statusRes.json();
  assert.equal(status.callbackUrl, `${customOrigin}/oauth/callback`);
  assert.equal(status.callbackUrlSource, "auto");
  assert.equal(status.identity.source, "kv");
  assert.equal(status.identity.editableInKv, true);
  assert.equal(status.identity.broadcasterLogin, "alice_live");
});

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return structuredClone(body);
    }
  };
}

async function flushMicrotasks(turns = 10) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function createStatusPayload(overrides = {}) {
  return {
    callbackUrl: `${ORIGIN}/oauth/callback`,
    workerOrigin: ORIGIN,
    secrets: {
      clientId: true,
      clientSecret: true,
      eventSubSecret: true,
      eventSubSecretValidFormat: true,
      ...(overrides.secrets || {})
    },
    identity: {
      configured: true,
      source: "kv",
      broadcasterLogin: "alice_live",
      botLogin: "alice_bot",
      ...(overrides.identity || {})
    },
    instructions: {
      configured: true,
      length: 12,
      text: "Be friendly.",
      ...(overrides.instructions || {})
    },
    botOAuth: {
      connected: false,
      ...(overrides.botOAuth || {})
    },
    broadcasterOAuth: {
      authorized: false,
      ...(overrides.broadcasterOAuth || {})
    },
    eventsub: {
      chatMessage: null,
      redemptions: null,
      error: null,
      ...(overrides.eventsub || {})
    }
  };
}

function mountSetupWizardClient(fetchImpl) {
  const html = renderSetupWizardHtml();
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script, "expected inline setup script");

  const elements = new Map();
  const getEl = (id) => {
    if (!elements.has(id)) {
      const classes = new Set(id === "destroyed-root" ? ["hidden"] : []);
      const listeners = new Map();
      elements.set(id, {
        id,
        value: "",
        textContent: "",
        className: "",
        disabled: false,
        checked: false,
        classList: {
          add: (cls) => classes.add(cls),
          remove: (cls) => classes.delete(cls),
          contains: (cls) => classes.has(cls)
        },
        addEventListener: (type, fn) => {
          if (!listeners.has(type)) listeners.set(type, []);
          listeners.get(type).push(fn);
        },
        dispatchEvent: (type) => {
          for (const fn of listeners.get(type) || []) {
            fn({ target: elements.get(id) });
          }
        },
        click: () => {
          for (const fn of listeners.get("click") || []) {
            fn({ target: elements.get(id) });
          }
        },
        select: () => {}
      });
    }
    return elements.get(id);
  };

  const docListeners = new Map();
  const winListeners = new Map();
  let nowMs = 10_000;

  const document = {
    visibilityState: "visible",
    getElementById: getEl,
    querySelectorAll: () => [],
    addEventListener: (type, fn) => {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    }
  };

  const window = {
    location: { reload: () => {} },
    addEventListener: (type, fn) => {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    }
  };

  const FakeDate = { now: () => nowMs };
  const immediateTimeout = (fn) => {
    fn();
    return 0;
  };

  const run = new Function("document", "window", "fetch", "navigator", "confirm", "Date", "setTimeout", script);
  run(
    document,
    window,
    fetchImpl,
    { clipboard: { writeText: async () => {} } },
    () => true,
    FakeDate,
    immediateTimeout
  );

  return {
    getEl,
    document,
    advanceTime: (ms) => {
      nowMs += ms;
    },
    triggerVisibility: (state) => {
      document.visibilityState = state;
      for (const fn of docListeners.get("visibilitychange") || []) fn();
    },
    triggerFocus: () => {
      for (const fn of winListeners.get("focus") || []) fn();
    }
  };
}

test("/setup client preserves unsaved edits and deliberately emptied fields across automatic and manual refreshes", async () => {
  const statusQueue = [createDeferred()];
  let statusCalls = 0;
  let serverStatus = createStatusPayload({
    identity: { configured: true, source: "kv", broadcasterLogin: "alice_live", botLogin: "alice_bot" },
    instructions: { configured: true, length: 12, text: "Be friendly." },
    botOAuth: { connected: false }
  });

  const ui = mountSetupWizardClient(async (path, init = {}) => {
    if (path === "/setup/api/status" && init.method === "GET") {
      statusCalls += 1;
      if (statusCalls === 1) {
        return statusQueue[0].promise;
      }
      return jsonResponse(serverStatus);
    }
    throw new Error(`unexpected fetch: ${init.method} ${path}`);
  });

  // Typing into a field before the initial status response arrives is preserved on initial hydration.
  const broadcasterEl = ui.getEl("broadcaster-login");
  broadcasterEl.value = "draft_channel";
  broadcasterEl.dispatchEvent("input");

  statusQueue[0].resolve(jsonResponse(serverStatus));
  await flushMicrotasks();

  assert.equal(broadcasterEl.value, "draft_channel");
  assert.equal(ui.getEl("bot-login").value, "alice_bot");
  assert.equal(ui.getEl("instructions-input").value, "Be friendly.");

  // Deliberately clear instructions (with input event) and bot-login (even without input event), and edit broadcaster.
  const instEl = ui.getEl("instructions-input");
  instEl.value = "";
  instEl.dispatchEvent("input");
  const botEl = ui.getEl("bot-login");
  botEl.value = "";
  broadcasterEl.value = "unsaved_channel";
  broadcasterEl.dispatchEvent("input");

  // Automatic refresh on tab return updates status badges while preserving all unsaved/emptied fields.
  serverStatus = createStatusPayload({
    identity: { configured: true, source: "kv", broadcasterLogin: "alice_live", botLogin: "alice_bot" },
    instructions: { configured: true, length: 12, text: "Be friendly." },
    botOAuth: { connected: true },
    broadcasterOAuth: { authorized: false }
  });
  ui.advanceTime(2000);
  ui.triggerVisibility("visible");
  await flushMicrotasks();

  assert.equal(statusCalls, 2);
  assert.equal(ui.getEl("bot-oauth-status").textContent, "Connected");
  assert.equal(instEl.value, "");
  assert.equal(botEl.value, "");
  assert.equal(broadcasterEl.value, "unsaved_channel");

  // Manual refreshes (top Refresh Status and Step 4 Refresh OAuth Status) behave identically.
  serverStatus = createStatusPayload({
    identity: { configured: true, source: "kv", broadcasterLogin: "alice_live", botLogin: "alice_bot" },
    instructions: { configured: true, length: 12, text: "Be friendly." },
    botOAuth: { connected: true },
    broadcasterOAuth: { authorized: true }
  });
  ui.getEl("refresh-all-btn").click();
  await flushMicrotasks();
  assert.equal(statusCalls, 3);
  assert.equal(ui.getEl("badge-oauth").textContent, "Both connected");
  assert.equal(instEl.value, "");
  assert.equal(botEl.value, "");
  assert.equal(broadcasterEl.value, "unsaved_channel");

  ui.getEl("refresh-oauth-btn").click();
  await flushMicrotasks();
  assert.equal(statusCalls, 4);
  assert.equal(ui.getEl("oauth-msg").textContent, "Both Twitch accounts are connected!");
  assert.equal(instEl.value, "");
  assert.equal(botEl.value, "");
  assert.equal(broadcasterEl.value, "unsaved_channel");
});

test("/setup client fetches fresh status after configuration mutations and ignores stale pre-mutation responses", async () => {
  const statusDeferreds = [];
  let statusCalls = 0;

  const ui = mountSetupWizardClient(async (path, init = {}) => {
    if (path === "/setup/api/status" && init.method === "GET") {
      statusCalls += 1;
      const d = createDeferred();
      statusDeferreds.push(d);
      return d.promise;
    }
    if (path === "/setup/api/instructions" && init.method === "POST") {
      return jsonResponse({ ok: true });
    }
    if (path === "/setup/api/identity" && init.method === "POST") {
      return jsonResponse({
        ok: true,
        identity: { broadcasterId: "111", broadcasterLogin: "new_chan", botId: "222", botLogin: "new_bot" }
      });
    }
    if (path === "/setup/api/eventsub" && init.method === "POST") {
      return jsonResponse({ ok: true, subscriptions: [{ type: "channel.chat.message" }] });
    }
    throw new Error(`unexpected fetch: ${init.method} ${path}`);
  });

  // 1. Initial load completes with instructions missing.
  statusDeferreds[0].resolve(jsonResponse(createStatusPayload({
    identity: { configured: false, source: "kv", broadcasterLogin: "", botLogin: "" },
    instructions: { configured: false, length: 0, text: "" }
  })));
  await flushMicrotasks();
  assert.equal(ui.getEl("badge-instructions").textContent, "Missing");

  // 2. Start a background auto-refresh BEFORE saving instructions (held pending).
  ui.advanceTime(2000);
  ui.triggerFocus();
  await flushMicrotasks();
  assert.equal(statusCalls, 2);

  // Save instructions while request #2 is still in flight -> must initiate fresh request #3.
  const instEl = ui.getEl("instructions-input");
  instEl.value = "Keep replies concise.";
  instEl.dispatchEvent("input");
  ui.getEl("save-instructions-btn").click();
  await flushMicrotasks();
  assert.equal(statusCalls, 3);

  // Fresh #3 resolves FIRST, then stale pre-mutation #2 resolves LATER -> UI must stay fresh.
  statusDeferreds[2].resolve(jsonResponse(createStatusPayload({
    identity: { configured: false, source: "kv", broadcasterLogin: "", botLogin: "" },
    instructions: { configured: true, length: 21, text: "Keep replies concise." }
  })));
  await flushMicrotasks();
  assert.equal(ui.getEl("badge-instructions").textContent, "Saved (21 chars)");

  statusDeferreds[1].resolve(jsonResponse(createStatusPayload({
    identity: { configured: false, source: "kv", broadcasterLogin: "", botLogin: "" },
    instructions: { configured: false, length: 0, text: "" }
  })));
  await flushMicrotasks();
  assert.equal(ui.getEl("badge-instructions").textContent, "Saved (21 chars)");

  // 3. Start another pre-mutation refresh (#4), save identity -> starts fresh #5.
  //    Even if stale #4 resolves BEFORE fresh #5, stale #4 must be ignored.
  ui.advanceTime(2000);
  ui.triggerVisibility("visible");
  await flushMicrotasks();
  assert.equal(statusCalls, 4);

  ui.getEl("broadcaster-login").value = "new_chan";
  ui.getEl("bot-login").value = "new_bot";
  ui.getEl("save-identity-btn").click();
  await flushMicrotasks();
  assert.equal(statusCalls, 5);

  statusDeferreds[3].resolve(jsonResponse(createStatusPayload({
    identity: { configured: false, source: "kv", broadcasterLogin: "", botLogin: "" },
    instructions: { configured: false, length: 0, text: "" }
  })));
  await flushMicrotasks();
  assert.equal(ui.getEl("badge-instructions").textContent, "Saved (21 chars)");

  statusDeferreds[4].resolve(jsonResponse(createStatusPayload({
    identity: { configured: true, source: "kv", broadcasterLogin: "new_chan", botLogin: "new_bot" },
    instructions: { configured: true, length: 21, text: "Keep replies concise." }
  })));
  await flushMicrotasks();
  assert.equal(ui.getEl("badge-identity").textContent, "Configured (KV)");
  assert.equal(ui.getEl("label-bot-login").textContent, "new_bot");

  // 4. EventSub registration while an auto-refresh (#6) is in flight initiates fresh #7.
  ui.advanceTime(2000);
  ui.triggerFocus();
  await flushMicrotasks();
  assert.equal(statusCalls, 6);

  ui.getEl("register-eventsub-btn").click();
  await flushMicrotasks();
  assert.equal(statusCalls, 7);

  statusDeferreds[6].resolve(jsonResponse(createStatusPayload({
    identity: { configured: true, source: "kv", broadcasterLogin: "new_chan", botLogin: "new_bot" },
    instructions: { configured: true, length: 21, text: "Keep replies concise." },
    eventsub: { chatMessage: { status: "enabled" }, redemptions: null, error: null }
  })));
  await flushMicrotasks();
  assert.equal(ui.getEl("badge-eventsub").textContent, "Enabled");
  statusDeferreds[5].resolve(jsonResponse(createStatusPayload({
    eventsub: { chatMessage: null, redemptions: null, error: null }
  })));
  await flushMicrotasks();
  assert.equal(ui.getEl("badge-eventsub").textContent, "Enabled");
});

test("/setup client deduplicates concurrent automatic refresh events and stops after self-destruct", async () => {
  const statusDeferreds = [];
  let statusCalls = 0;

  const ui = mountSetupWizardClient(async (path, init = {}) => {
    if (path === "/setup/api/status" && init.method === "GET") {
      statusCalls += 1;
      const d = createDeferred();
      statusDeferreds.push(d);
      return d.promise;
    }
    if (path === "/setup/api/complete" && init.method === "POST") {
      return jsonResponse({ ok: true, destroyed: true });
    }
    throw new Error(`unexpected fetch: ${init.method} ${path}`);
  });

  // Initial load completes.
  statusDeferreds[0].resolve(jsonResponse(createStatusPayload({ botOAuth: { connected: false } })));
  await flushMicrotasks();
  assert.equal(statusCalls, 1);

  // Move past debounce window and fire visibilitychange + focus + manual refresh concurrently.
  ui.advanceTime(2000);
  ui.triggerVisibility("visible");
  ui.triggerFocus();
  ui.getEl("refresh-all-btn").click();
  await flushMicrotasks();
  assert.equal(statusCalls, 2, "concurrent refreshes must share a single in-flight request");

  statusDeferreds[1].resolve(jsonResponse(createStatusPayload({ botOAuth: { connected: true } })));
  await flushMicrotasks();
  assert.equal(ui.getEl("bot-oauth-status").textContent, "Connected");

  // Rapid focus within debounce window does not issue another fetch.
  ui.advanceTime(500);
  ui.triggerFocus();
  await flushMicrotasks();
  assert.equal(statusCalls, 2);

  // After debounce window, focus issues a new refresh.
  ui.advanceTime(1500);
  ui.triggerFocus();
  await flushMicrotasks();
  assert.equal(statusCalls, 3);
  statusDeferreds[2].resolve(jsonResponse(createStatusPayload({ botOAuth: { connected: true } })));
  await flushMicrotasks();

  // After completing setup, wizard-root is hidden and auto-refresh does not fire.
  ui.getEl("complete-btn").click();
  await flushMicrotasks();
  assert.equal(ui.getEl("wizard-root").classList.contains("hidden"), true);
  ui.advanceTime(5000);
  ui.triggerVisibility("visible");
  ui.triggerFocus();
  await flushMicrotasks();
  assert.equal(statusCalls, 3);
});
