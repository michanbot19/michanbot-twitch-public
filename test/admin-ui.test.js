import test from "node:test";
import assert from "node:assert/strict";
import { handleAdminRequest, isAdminAvailable, TWITCH_FEATURES_KEY } from "../src/admin.ts";
import { loadTwitchEmotes } from "../src/emotes.ts";
import { createEmotesModule } from "../src/modules/emotes.ts";
import { isEmoteUsageEnabled } from "../src/emotes/usage.ts";
import { loadTwitchRedemptions, matchRedemptionRule } from "../src/redemptions.ts";
import { createRedemptionsModule } from "../src/modules/redemptions.ts";
import { runReminderCheck } from "../src/reminders.ts";
import { deliverReply } from "../src/delivery/service.ts";
import { getTwitchInstructions, MAX_PLATFORM_INSTRUCTIONS_LENGTH } from "../src/platform-instructions.ts";
import { startBroadcasterOAuth, startOAuth, finishOAuth, TWITCH_BROADCASTER_GRANTS_KEY } from "../src/oauth/handlers.ts";
import { BROADCASTER_REDEMPTIONS_TOKEN_KEY } from "../src/oauth.ts";
import { resolveEventSubTrigger } from "../src/triggers.ts";
import { identityEnv, identity } from "./support/twitch-identity.js";

const ADMIN_TOKEN = "super-secret-admin-passphrase-2026";
const ORIGIN = "https://my-bot-twitch.example.workers.dev";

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

function createAdminEnv(overrides = {}) {
  return {
    ...identityEnv,
    ADMIN_TOKEN,
    SETUP_TOKEN: "setup-secret-passphrase-never-leak",
    TWITCH_CLIENT_ID: "client-id-123",
    TWITCH_CLIENT_SECRET: "client-secret-never-leak",
    TWITCH_EVENTSUB_SECRET: "eventsub-signing-secret-never-leak",
    TWITCH_REDIRECT_URI: `${ORIGIN}/oauth/callback`,
    TWITCH_CONFIG: createMockKv(),
    TWITCH_TOKENS: createMockKv({
      bot_oauth: JSON.stringify({
        access_token: "bot-oauth-token-never-leak",
        refresh_token: "bot-refresh-token-never-leak",
        scope: ["user:read:chat", "user:write:chat", "user:bot"]
      })
    }),
    TWITCH_REMINDERS_DB: {
      prepare() {
        return {
          bind() { return this; },
          async run() { return { meta: { changes: 0 } }; },
          async all() { return { results: [] }; }
        };
      }
    },
    REPLY_QUEUE: { async send() {} },
    BRAIN_SERVICE: { async generateText() { return { text: "ok", model: "test" }; } },
    ...overrides
  };
}

function createMockTwitchFetch(options = {}) {
  const subs = options.subs ? [...options.subs] : [];
  const denyTypes = new Set(options.denyTypes || []);
  return async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith("https://id.twitch.tv/oauth2/token")) {
      return Response.json({ access_token: "app-token-never-leak" });
    }
    if (u.startsWith("https://api.twitch.tv/helix/users")) {
      return Response.json({
        data: [
          {
            id: identity.broadcasterId,
            login: identity.broadcasterLogin,
            display_name: "ExampleStreamer",
            profile_image_url: "https://static-cdn.jtvnw.net/jtv_user_pictures/streamer-avatar.png"
          },
          {
            id: identity.botId,
            login: identity.botLogin,
            display_name: "MiChanBot",
            profile_image_url: "https://static-cdn.jtvnw.net/jtv_user_pictures/bot-avatar.png"
          }
        ]
      });
    }
    if (u.startsWith("https://api.twitch.tv/helix/chat/emotes")) {
      return Response.json({
        data: [
          {
            id: "emotesv2_cheer123",
            name: "sampleCheer",
            images: { url_2x: "https://static-cdn.jtvnw.net/emoticons/v2/emotesv2_cheer123/static/light/2.0" }
          }
        ]
      });
    }
    if (u.startsWith("https://api.twitch.tv/helix/eventsub/subscriptions") && (!init.method || init.method === "GET")) {
      return Response.json({ data: subs });
    }
    if (u.startsWith("https://api.twitch.tv/helix/eventsub/subscriptions") && init.method === "POST") {
      const body = JSON.parse(init.body);
      if ((options.conflictTypes || []).includes(body.type)) {
        return Response.json({ error: "Conflict", status: 409, message: "subscription already exists" }, { status: 409 });
      }
      if (denyTypes.has(body.type)) {
        return Response.json({ error: "Forbidden", status: 403, message: "subscription missing proper authorization" }, { status: 403 });
      }
      const created = {
        id: `sub-${subs.length + 1}`,
        type: body.type,
        version: body.version,
        status: "enabled",
        condition: body.condition,
        transport: body.transport
      };
      subs.push(created);
      return Response.json({ data: [created] }, { status: 202 });
    }
    if (u.startsWith("https://api.twitch.tv/helix/eventsub/subscriptions") && init.method === "DELETE") {
      if (options.failDelete) {
        return new Response(null, { status: 500 });
      }
      const id = new URL(u).searchParams.get("id");
      const idx = subs.findIndex(sub => sub.id === id);
      if (idx === -1) return new Response(null, { status: 404 });
      subs.splice(idx, 1);
      return new Response(null, { status: 204 });
    }
    throw new Error(`unexpected fetch: ${u}`);
  };
}

function extractCookiePair(response) {
  const header = response.headers.get("Set-Cookie") || "";
  return header.split(";")[0];
}

async function unlockAdmin(env, token = ADMIN_TOKEN) {
  const url = new URL(`${ORIGIN}/admin/api/unlock`);
  const req = new Request(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Requested-With": "michanbot-admin",
      Origin: ORIGIN
    },
    body: JSON.stringify({ token })
  });
  return handleAdminRequest(req, url, env);
}

function authedRequest(env, path, method, cookie, payload, requestFn) {
  const url = new URL(`${ORIGIN}${path}`);
  const headers = { Cookie: cookie };
  if (method !== "GET" && method !== "HEAD") {
    headers["Content-Type"] = "application/json";
    headers["X-Requested-With"] = "michanbot-admin";
    headers["Origin"] = ORIGIN;
  }
  return handleAdminRequest(
    new Request(url, {
      method,
      headers,
      body: payload !== undefined ? JSON.stringify(payload) : undefined
    }),
    url,
    env,
    requestFn
  );
}

test("/admin fails closed (404) with zero KV reads when ADMIN_TOKEN is absent or too short", async () => {
  for (const token of [undefined, "", "   ", "too-short-12345"]) {
    const kv = createMockKv();
    const env = createAdminEnv({ ADMIN_TOKEN: token, TWITCH_CONFIG: kv });
    assert.equal(isAdminAvailable(env), false);

    for (const path of ["/admin", "/admin/", "/admin/api/config", "/admin/api/unlock"]) {
      const url = new URL(`${ORIGIN}${path}`);
      const res = await handleAdminRequest(new Request(url), url, env);
      assert.equal(res.status, 404, `expected 404 for ${path}`);
    }
    assert.equal(kv.readCount, 0);
  }
});

test("/admin enforces auth/CSRF/CSP, serves simplified sidebar UI without Reload KV or Lock Session, and compiles valid inline JS", async () => {
  const env = createAdminEnv();
  const pageUrl = new URL(`${ORIGIN}/admin`);

  const unlockPage = await handleAdminRequest(new Request(pageUrl), pageUrl, env);
  assert.equal(unlockPage.status, 200);
  assert.equal(unlockPage.headers.get("Cache-Control"), "no-store");
  assert.equal(unlockPage.headers.get("X-Frame-Options"), "DENY");
  assert.match(unlockPage.headers.get("Content-Security-Policy") || "", /img-src https:\/\/static-cdn\.jtvnw\.net data:/);
  const unlockHtml = await unlockPage.text();
  assert.match(unlockHtml, /Twitch Bot Admin/);
  assert.match(unlockHtml, /Unlock Admin Panel/);
  assert.doesNotMatch(unlockHtml, /MiChanBot/);
  const unlockScript = unlockHtml.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(unlockScript);
  assert.doesNotThrow(() => new Function(unlockScript), "unlock script must be valid JS");

  // Unauthenticated API returns 401; missing CSRF returns 403; wrong token returns 401.
  assert.equal((await handleAdminRequest(new Request(`${ORIGIN}/admin/api/config`), new URL(`${ORIGIN}/admin/api/config`), env)).status, 401);
  assert.equal((await handleAdminRequest(
    new Request(`${ORIGIN}/admin/api/unlock`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: ADMIN_TOKEN })
    }),
    new URL(`${ORIGIN}/admin/api/unlock`),
    env
  )).status, 403);
  assert.equal((await unlockAdmin(env, "wrong-admin-passphrase-1234567890")).status, 401);

  const ok = await unlockAdmin(env);
  assert.equal(ok.status, 200);
  const cookie = extractCookiePair(ok);

  const dashPage = await handleAdminRequest(
    new Request(pageUrl, { headers: { Cookie: cookie } }),
    pageUrl,
    env
  );
  assert.equal(dashPage.status, 200);
  const dashHtml = await dashPage.text();
  assert.match(dashHtml, /<title>Twitch Bot Admin<\/title>/);
  assert.match(dashHtml, /id="sidebar-brand-title">Twitch Bot<\/div>/);
  assert.doesNotMatch(dashHtml, /MiChanBot/);
  assert.match(dashHtml, /Core/);
  assert.match(dashHtml, /id="nav-features-group"/);
  assert.match(dashHtml, /class="nav-group-label">Features<\/div>/);
  assert.match(dashHtml, /class="nav-divider"/);
  assert.match(dashHtml, /Mention Replies/);
  assert.match(dashHtml, /data-tab="mentions"/);
  assert.match(dashHtml, /mentions-master-switch/);
  assert.match(dashHtml, /Emotes/);
  assert.match(dashHtml, /data-tab="emotes"/);
  assert.match(dashHtml, /emotes-master-switch/);
  assert.match(dashHtml, /Point Redemption/);
  assert.match(dashHtml, /core-master-switch/);
  assert.doesNotMatch(dashHtml, /id="core-master-switch"[^>]*disabled/);
  assert.match(dashHtml, /redemptions-master-switch/);
  assert.match(dashHtml, /Follower Greeting/);
  assert.match(dashHtml, /follows-master-switch/);
  assert.match(dashHtml, /data-tab="follows"/);
  assert.match(dashHtml, /Break Reminder/);
  assert.match(dashHtml, /reminders-master-switch/);
  assert.match(dashHtml, /data-tab="reminders"/);
  assert.match(dashHtml, /id="reminders-interval"/);
  assert.match(dashHtml, /id="reminders-language"/);
  assert.match(dashHtml, /id="reminders-instructions"/);
  assert.match(dashHtml, /id="reset-reminders-instructions-btn"/);
  assert.match(dashHtml, /id="save-reminders-btn"/);
  assert.match(dashHtml, /data-tab="developer"/);
  assert.doesNotMatch(dashHtml, /data-tab="experimental"|data-tab="debug"/);
  // Sidebar order: Core -> Features (Mention Replies, Emotes, Break Reminder, Point Redemption, Follower Greeting) -> Developer.
  const navSection = dashHtml.match(/<nav class="nav-list"[\s\S]*?<\/nav>/)?.[0] || "";
  const tabOrder = Array.from(navSection.matchAll(/data-tab="([^"]+)"/g), m => m[1]);
  assert.deepEqual(tabOrder, ["core", "mentions", "emotes", "reminders", "redemptions", "follows", "developer"]);
  const featuresGroup = navSection.match(/<div id="nav-features-group"[\s\S]*?<\/div>\s*<div class="nav-divider"/)?.[0] || "";
  const groupedTabs = Array.from(featuresGroup.matchAll(/data-tab="([^"]+)"/g), m => m[1]);
  assert.deepEqual(groupedTabs, ["mentions", "emotes", "reminders", "redemptions", "follows"]);
  // Feature settings start hidden and are revealed only when both Core and that feature are ON.
  for (const id of ["mentions", "emotes", "reminders", "redemptions", "follows"]) {
    assert.match(dashHtml, new RegExp(`<div class="hidden" data-feature-content="${id}">`));
    assert.match(dashHtml, new RegExp(`class="card feature-off-note hidden" data-feature-off="${id}"`));
    assert.match(dashHtml, new RegExp(`data-core-paused="${id}"`));
  }
  assert.doesNotMatch(dashHtml, /data-feature-content="core"/);
  const corePanel = dashHtml.match(/<section id="panel-core"[\s\S]*?<\/section>/)?.[0] || "";
  assert.match(corePanel, /id="accounts-grid"/);
  assert.match(corePanel, /id="instructions-textarea"/);
  assert.doesNotMatch(corePanel, /id="emotes-list"|id="identity-source-pill"|id="identity-env-note"/);
  assert.doesNotMatch(corePanel, /MiChanBot/);
  const mentionsPanel = dashHtml.match(/<section id="panel-mentions"[\s\S]*?<\/section>/)?.[0] || "";
  assert.match(mentionsPanel, /Twitch Chat Connection/);
  assert.match(mentionsPanel, /Manage Connection/);
  assert.doesNotMatch(mentionsPanel, /Chat Listening &amp; EventSub|channel\.chat\.message/);
  const remindersPanel = dashHtml.match(/<section id="panel-reminders"[\s\S]*?<\/section>/)?.[0] || "";
  assert.match(remindersPanel, /<option value="English" selected>English<\/option>/);
  assert.match(remindersPanel, /Output language for generated break reminders\./);
  assert.doesNotMatch(remindersPanel, /\(default English\)/);
  assert.match(remindersPanel, /id="send-sample-reminder-btn"/);
  const emotesPanel = dashHtml.match(/<section id="panel-emotes"[\s\S]*?<\/section>/)?.[0] || "";
  assert.match(emotesPanel, /id="emotes-list"/);
  assert.match(emotesPanel, /id="emotes-master-switch"/);
  const developerPanel = dashHtml.match(/<section id="panel-developer"[\s\S]*?<\/section>/)?.[0] || "";
  assert.match(developerPanel, /<h2>Debug<\/h2>/);
  assert.match(developerPanel, /Diagnostic Reply/);
  assert.match(developerPanel, /id="diagnostic-reply-switch"/);
  assert.doesNotMatch(developerPanel, /<input[^>]+type="text"|<textarea/i, "Developer Debug section must not contain any text field");
  assert.match(developerPanel, /<h2>Experimental<\/h2>/);
  assert.match(developerPanel, /There are currently no experimental features available\./);
  assert.doesNotMatch(developerPanel, /emote-usage-switch|MiChanBot/);
  assert.doesNotMatch(dashHtml, /id="panel-experimental"|id="panel-debug"/);
  assert.match(dashHtml, /Add a meaning for this emote to allow the bot to understand and use this emote\./);
  assert.match(dashHtml, /\.emote-group-header\s*\{/);
  assert.match(dashHtml, /function groupEmoteDraft\(list\)/);
  assert.match(dashHtml, /function renderFeatureContentVisibility\(\)/);
  assert.match(dashHtml, /featuresGroup\.classList\.toggle\("hidden", !coreOn\)/);
  assert.match(dashHtml, /feature-modal-backdrop/);
  assert.match(dashHtml, /\.emote-meaning\s*\{[\s\S]*overflow-y:\s*auto/);
  assert.match(dashHtml, /emote-thumb/);
  assert.match(dashHtml, /rule-summary/);
  assert.match(dashHtml, /Remaining/);
  assert.doesNotMatch(dashHtml, /Reload KV|Lock Session|Auto lang|Weighted \(/);

  const dashScript = dashHtml.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(dashScript);
  assert.doesNotThrow(() => new Function(dashScript), "dashboard script must be valid JS");

  // Tampered cookie is rejected.
  const tamperedCookie = cookie.slice(0, -2) + (cookie.endsWith("ff") ? "00" : "ff");
  assert.equal((await authedRequest(env, "/admin/api/config", "GET", tamperedCookie)).status, 401);
});

test("/admin returns Twitch avatars for connected accounts, defaults Core/Mentions/Emotes ON, and handles per-feature Point Redemption toggle with permission popup", async () => {
  const mockFetch = createMockTwitchFetch({
    subs: [
      {
        id: "sub-chat",
        type: "channel.chat.message",
        version: "1",
        status: "enabled",
        condition: { broadcaster_user_id: identity.broadcasterId, user_id: identity.botId },
        transport: { method: "webhook", callback: `${ORIGIN}/twitch` }
      }
    ],
    denyTypes: ["channel.channel_points_custom_reward_redemption.add"]
  });

  const env = createAdminEnv();
  const cookie = extractCookiePair(await unlockAdmin(env));

  // 1. Config reports connected avatars and Core, Mention Replies, and Emotes ON by default while Point Redemption is OFF.
  const cfgRes = await authedRequest(env, "/admin/api/config", "GET", cookie, undefined, mockFetch);
  assert.equal(cfgRes.status, 200);
  const cfgText = await cfgRes.text();
  assert.doesNotMatch(
    cfgText,
    /super-secret-admin-passphrase|setup-secret-passphrase|client-secret-never-leak|eventsub-signing-secret-never-leak|bot-oauth-token-never-leak|bot-refresh-token-never-leak|app-token-never-leak/
  );
  const cfg = JSON.parse(cfgText);
  assert.equal(cfg.accounts.broadcaster.connected, true);
  assert.equal(cfg.accounts.broadcaster.avatarUrl, "https://static-cdn.jtvnw.net/jtv_user_pictures/streamer-avatar.png");
  assert.equal(cfg.accounts.bot.connected, true);
  assert.equal(cfg.accounts.bot.avatarUrl, "https://static-cdn.jtvnw.net/jtv_user_pictures/bot-avatar.png");
  assert.equal(
    cfg.emotes.images.sampleCheer,
    "https://static-cdn.jtvnw.net/emoticons/v2/emotesv2_cheer123/default/dark/2.0"
  );
  assert.equal(cfg.emotes.channelEmotesChecked, true);
  assert.deepEqual(cfg.emotes.channelEmotes, [
    {
      code: "sampleCheer",
      imageUrl: "https://static-cdn.jtvnw.net/emoticons/v2/emotesv2_cheer123/default/dark/2.0",
      emoteType: "",
      tier: ""
    }
  ]);

  const core = cfg.features.find(f => f.id === "core");
  const mentions = cfg.features.find(f => f.id === "mentions");
  const emotes = cfg.features.find(f => f.id === "emotes");
  const red = cfg.features.find(f => f.id === "redemptions");
  assert.equal(core.locked, false);
  assert.equal(core.enabled, true);
  assert.equal(core.setupComplete, true);
  assert.equal(mentions.locked, false);
  assert.equal(mentions.enabled, true);
  assert.equal(mentions.eventSub.active, true);
  assert.equal(emotes.locked, false);
  assert.equal(emotes.enabled, true);
  assert.equal(red.locked, false);
  assert.equal(red.enabled, false);

  // 2. Toggling Point Redemption ON without channel:read:redemptions returns 409 missing_permission with exact feature scope.
  const enableRedDenied = await authedRequest(
    env,
    "/admin/api/features/toggle",
    "POST",
    cookie,
    { featureId: "redemptions", enabled: true },
    mockFetch
  );
  assert.equal(enableRedDenied.status, 409);
  const deniedBody = await enableRedDenied.json();
  assert.equal(deniedBody.code, "missing_permission");
  assert.equal(deniedBody.eventSubType, "channel.channel_points_custom_reward_redemption.add");
  assert.equal(deniedBody.permissions.length, 1);
  assert.equal(deniedBody.permissions[0].scope, "channel:read:redemptions");

  // 3. After granting permission, enabling Point Redemption activates EventSub and sets KV flag ON.
  const allowedFetch = createMockTwitchFetch({
    subs: [
      {
        id: "sub-chat",
        type: "channel.chat.message",
        version: "1",
        status: "enabled",
        condition: { broadcaster_user_id: identity.broadcasterId, user_id: identity.botId },
        transport: { method: "webhook", callback: `${ORIGIN}/twitch` }
      }
    ]
  });
  const enableRedOk = await authedRequest(
    env,
    "/admin/api/features/toggle",
    "POST",
    cookie,
    { featureId: "redemptions", enabled: true },
    allowedFetch
  );
  assert.equal(enableRedOk.status, 200);
  assert.equal((await enableRedOk.json()).enabled, true);

  // 4. Save a reward rule, verify runtime matches when enabled, then toggle Point Redemption OFF and verify runtime ignores it without deleting the rule.
  await authedRequest(env, "/admin/api/redemptions", "PUT", cookie, {
    rules: { hihi: { prompt: "Say hi warmly!", language: "auto", enabled: true } }
  });
  assert.ok(await createRedemptionsModule(env).matchReward({ id: "r1", title: "hihi" }));

  const disableRed = await authedRequest(
    env,
    "/admin/api/features/toggle",
    "POST",
    cookie,
    { featureId: "redemptions", enabled: false },
    allowedFetch
  );
  assert.equal(disableRed.status, 200);
  assert.equal(JSON.parse(env.TWITCH_CONFIG.store.get(TWITCH_FEATURES_KEY)).redemptions.enabled, false);
  assert.equal(await createRedemptionsModule(env).matchReward({ id: "r1", title: "hihi" }), null);
  assert.ok((await loadTwitchRedemptions(env)).hihi, "saved reward rule remains intact while feature is toggled off");
});

test("Core master switch defaults ON even before accounts are connected, reports setupComplete false, and hides avatars until logged in", async () => {
  const env = createAdminEnv({
    TWITCH_TOKENS: createMockKv()
  });
  const cookie = extractCookiePair(await unlockAdmin(env));
  const mockFetch = createMockTwitchFetch({ subs: [] });

  const cfgRes = await authedRequest(env, "/admin/api/config", "GET", cookie, undefined, mockFetch);
  assert.equal(cfgRes.status, 200);
  const cfg = await cfgRes.json();

  assert.equal(cfg.accounts.broadcaster.connected, false);
  assert.equal(cfg.accounts.broadcaster.avatarUrl, null);
  assert.equal(cfg.accounts.bot.connected, false);
  assert.equal(cfg.accounts.bot.avatarUrl, null);
  const core = cfg.features.find(f => f.id === "core");
  const mentions = cfg.features.find(f => f.id === "mentions");
  const emotes = cfg.features.find(f => f.id === "emotes");
  assert.equal(core.locked, false);
  assert.equal(core.enabled, true);
  assert.equal(core.setupComplete, false);
  assert.equal(mentions.enabled, true);
  assert.equal(mentions.setupComplete, false);
  assert.equal(emotes.enabled, true);
});

test("per-feature broadcaster OAuth requests only that feature's scope and safely redirects back to /admin", async () => {
  const env = createAdminEnv();

  // Feature-specific Core broadcaster OAuth asks only for channel:bot.
  const coreRedirect = await startBroadcasterOAuth(
    env,
    new URL(`${ORIGIN}/oauth/broadcaster/start?feature=core&return_to=/admin%23core`)
  );
  assert.equal(coreRedirect.status, 302);
  const coreAuthUrl = new URL(coreRedirect.headers.get("Location"));
  assert.equal(coreAuthUrl.searchParams.get("scope"), "channel:bot");

  // Feature-specific Redemptions broadcaster OAuth asks only for channel:read:redemptions.
  const redRedirect = await startBroadcasterOAuth(
    env,
    new URL(`${ORIGIN}/oauth/broadcaster/start?feature=redemptions&return_to=/admin%3Foauth%3Dok%26feature%3Dredemptions%23redemptions`)
  );
  assert.equal(redRedirect.status, 302);
  const redAuthUrl = new URL(redRedirect.headers.get("Location"));
  assert.equal(redAuthUrl.searchParams.get("scope"), "channel:read:redemptions");
  const redState = redAuthUrl.searchParams.get("state");

  // Unknown feature is rejected with 400.
  const badFeature = await startBroadcasterOAuth(
    env,
    new URL(`${ORIGIN}/oauth/broadcaster/start?feature=unknown_scope`)
  );
  assert.equal(badFeature.status, 400);

  // Open redirect attempt is stripped.
  const openRedirect = await startBroadcasterOAuth(
    env,
    new URL(`${ORIGIN}/oauth/broadcaster/start?feature=redemptions&return_to=https://evil.example`)
  );
  const openState = new URL(openRedirect.headers.get("Location")).searchParams.get("state");
  assert.equal(JSON.parse(env.TWITCH_TOKENS.store.get(`oauth_state:${openState}`)).returnTo, undefined);

  // Completing redemptions broadcaster OAuth records scope grant, stores read-only redemptions token, and redirects back to /admin.
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.startsWith("https://id.twitch.tv/oauth2/token")) {
      return Response.json({
        access_token: "broadcaster-redemptions-token",
        refresh_token: "broadcaster-refresh-token",
        expires_in: 3600
      });
    }
    if (u.startsWith("https://id.twitch.tv/oauth2/validate")) {
      return Response.json({
        user_id: identity.broadcasterId,
        login: identity.broadcasterLogin,
        scopes: ["channel:read:redemptions"]
      });
    }
    throw new Error(`unexpected fetch: ${u}`);
  };
  try {
    const finishRes = await finishOAuth(
      new URL(`${ORIGIN}/oauth/callback?code=abc&state=${redState}`),
      env
    );
    assert.equal(finishRes.status, 302);
    assert.equal(
      finishRes.headers.get("Location"),
      `${ORIGIN}/admin?oauth=ok&feature=redemptions#redemptions`
    );
    const grants = JSON.parse(env.TWITCH_CONFIG.store.get(TWITCH_BROADCASTER_GRANTS_KEY));
    assert.ok(grants["channel:read:redemptions"] > 0);
    assert.equal(env.TWITCH_TOKENS.store.get(`oauth_state:${redState}`), undefined);
    const storedRedToken = JSON.parse(env.TWITCH_TOKENS.store.get(BROADCASTER_REDEMPTIONS_TOKEN_KEY));
    assert.equal(storedRedToken.access_token, "broadcaster-redemptions-token");
    assert.equal(storedRedToken.refresh_token, "broadcaster-refresh-token");
    assert.equal(storedRedToken.user_id, identity.broadcasterId);
    assert.deepEqual(storedRedToken.scope, ["channel:read:redemptions"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("/admin saves and validates emotes, redemptions, and instructions, and surfaces corrupt KV raw text", async () => {
  const env = createAdminEnv({
    TWITCH_CONFIG: createMockKv({
      emotes: "{not valid json",
      instructions: "Valid instructions"
    })
  });
  const cookie = extractCookiePair(await unlockAdmin(env));
  const mockFetch = createMockTwitchFetch({ subs: [] });

  const cfg = await (await authedRequest(env, "/admin/api/config", "GET", cookie, undefined, mockFetch)).json();
  assert.match(cfg.emotes.error, /JSON|Unexpected|Expected/i);
  assert.equal(cfg.emotes.raw, "{not valid json");

  // Save valid emotes.
  const emoteRes = await authedRequest(env, "/admin/api/emotes", "PUT", cookie, {
    emotes: { sampleCheer: "  Cheering   with pom-poms!  " }
  });
  assert.equal(emoteRes.status, 200);
  assert.deepEqual(await loadTwitchEmotes(env), { sampleCheer: "Cheering with pom-poms!" });

  // Save valid instructions and reject over-budget instructions.
  const instRes = await authedRequest(env, "/admin/api/instructions", "PUT", cookie, {
    instructions: "Be friendly and concise."
  });
  assert.equal(instRes.status, 200);
  assert.match(await getTwitchInstructions(env), /Be friendly and concise\./);

  const tooLong = await authedRequest(env, "/admin/api/instructions", "PUT", cookie, {
    instructions: "x".repeat(MAX_PLATFORM_INSTRUCTIONS_LENGTH - 50)
  });
  assert.equal(tooLong.status, 400);

  // Save weighted redemption rule and verify matchRedemptionRule.
  const redRes = await authedRequest(env, "/admin/api/redemptions", "PUT", cookie, {
    rules: {
      hihi: {
        language: "auto",
        enabled: true,
        prompts: [
          { weight: 0.7, prompt: "Greet warmly." },
          { weight: 0.3, prompt: "Greet warmly and ask a short question." }
        ]
      }
    }
  });
  assert.equal(redRes.status, 200);
  assert.equal(matchRedemptionRule(await loadTwitchRedemptions(env), { id: "x", title: "HIHI" })?.prompts?.length, 2);
});

test("Follower Greeting: bot moderator scope popup, EventSub v2 with moderator condition, prompt save, and runtime switch", async () => {
  const chatSub = {
    id: "sub-chat",
    type: "channel.chat.message",
    version: "1",
    status: "enabled",
    condition: { broadcaster_user_id: identity.broadcasterId, user_id: identity.botId },
    transport: { method: "webhook", callback: `${ORIGIN}/twitch` }
  };
  const env = createAdminEnv();
  const cookie = extractCookiePair(await unlockAdmin(env));

  // 1. Config lists the feature OFF, with a bot permission that is not yet granted and a moderator note.
  const deniedFetch = createMockTwitchFetch({ subs: [chatSub], denyTypes: ["channel.follow"] });
  const cfg = await (await authedRequest(env, "/admin/api/config", "GET", cookie, undefined, deniedFetch)).json();
  const fol = cfg.features.find(f => f.id === "follows");
  assert.equal(fol.label, "Follower Greeting");
  assert.equal(fol.enabled, false);
  assert.equal(fol.eventSub.type, "channel.follow");
  assert.equal(fol.permissions.length, 1);
  assert.equal(fol.permissions[0].targetAccount, "bot");
  assert.equal(fol.permissions[0].scope, "moderator:read:followers");
  assert.equal(fol.permissions[0].granted, false);
  assert.match(fol.permissions[0].note, /moderator/);
  assert.equal(cfg.follows.config, null);
  assert.match(cfg.follows.defaultPrompt, /followed the channel/);
  // Core's bot permission is unaffected by the new scope check.
  assert.equal(cfg.features.find(f => f.id === "core").permissions.find(p => p.targetAccount === "bot").granted, true);

  // 2. Enabling without the bot scope returns 409 missing_permission for only this feature's scope.
  const denied = await authedRequest(env, "/admin/api/features/toggle", "POST", cookie, { featureId: "follows", enabled: true }, deniedFetch);
  assert.equal(denied.status, 409);
  const deniedBody = await denied.json();
  assert.equal(deniedBody.code, "missing_permission");
  assert.deepEqual(deniedBody.permissions.map(p => p.scope), ["moderator:read:followers"]);

  // 3. Once allowed, EventSub v2 is registered with the bot as moderator and the flag is saved ON.
  const allowedFetch = createMockTwitchFetch({ subs: [chatSub] });
  const posted = [];
  const recordingFetch = async (url, init = {}) => {
    if (String(url).includes("/eventsub/subscriptions") && init.method === "POST") {
      posted.push(JSON.parse(init.body));
    }
    return allowedFetch(url, init);
  };
  const enabled = await authedRequest(env, "/admin/api/features/toggle", "POST", cookie, { featureId: "follows", enabled: true }, recordingFetch);
  assert.equal(enabled.status, 200);
  assert.equal(posted.length, 1);
  assert.equal(posted[0].type, "channel.follow");
  assert.equal(posted[0].version, "2");
  assert.deepEqual(posted[0].condition, {
    broadcaster_user_id: identity.broadcasterId,
    moderator_user_id: identity.botId
  });
  assert.equal(JSON.parse(env.TWITCH_CONFIG.store.get(TWITCH_FEATURES_KEY)).follows.enabled, true);

  // 4. Save weighted greeting prompts; invalid input is rejected.
  const bad = await authedRequest(env, "/admin/api/follows", "PUT", cookie, { config: { prompt: "   " } });
  assert.equal(bad.status, 400);
  const saved = await authedRequest(env, "/admin/api/follows", "PUT", cookie, {
    config: { prompts: [{ weight: 0.7, prompt: "Welcome  warmly!" }, { weight: 0.3, prompt: "Welcome with a joke" }] }
  });
  assert.equal(saved.status, 200);
  assert.deepEqual((await saved.json()).config, {
    prompts: [{ weight: 0.7, prompt: "Welcome warmly!" }, { weight: 0.3, prompt: "Welcome with a joke" }]
  });

  const followEvent = {
    user_id: "444",
    user_login: "fresh_follower",
    broadcaster_user_id: identity.broadcasterId,
    followed_at: "2026-12-17T11:00:00Z"
  };
  const followSub = {
    type: "channel.follow",
    condition: { broadcaster_user_id: identity.broadcasterId, moderator_user_id: identity.botId }
  };
  const resolved = await resolveEventSubTrigger(followSub, followEvent, env, identity);
  assert.equal(resolved?.kind, "follow");
  assert.ok(["Welcome warmly!", "Welcome with a joke"].includes(resolved.message.follow.prompt));

  // 5. Switching OFF kills the feature: flag OFF, Twitch subscription deleted, trigger drops events,
  //    chat subscription untouched, saved prompts kept.
  const deletes = [];
  const offFetch = async (url, init = {}) => {
    if (init.method === "DELETE") deletes.push(new URL(String(url)).searchParams.get("id"));
    return allowedFetch(url, init);
  };
  const off = await authedRequest(env, "/admin/api/features/toggle", "POST", cookie, { featureId: "follows", enabled: false }, offFetch);
  assert.equal(off.status, 200);
  assert.equal((await off.json()).unsubscribed, 1);
  assert.equal(deletes.length, 1);
  assert.notEqual(deletes[0], "sub-chat");
  assert.equal(JSON.parse(env.TWITCH_CONFIG.store.get(TWITCH_FEATURES_KEY)).follows.enabled, false);
  assert.equal(await resolveEventSubTrigger(followSub, followEvent, env, identity), null);
  assert.ok(env.TWITCH_CONFIG.store.get("follows"));
  const afterOff = await (await authedRequest(env, "/admin/api/config", "GET", cookie, undefined, allowedFetch)).json();
  assert.equal(afterOff.features.find(f => f.id === "follows").enabled, false);
  assert.equal(afterOff.features.find(f => f.id === "core").enabled, true);

  // 6. Corrupt KV JSON is surfaced for repair.
  env.TWITCH_CONFIG.store.set("follows", "{broken");
  const corrupt = await (await authedRequest(env, "/admin/api/config", "GET", cookie, undefined, allowedFetch)).json();
  assert.ok(corrupt.follows.error);
  assert.equal(corrupt.follows.raw, "{broken");
});

test("Follower Greeting is OFF by default and stays dead even if Twitch unsubscribe fails", async () => {
  const followEvent = {
    user_id: "445",
    user_login: "another_follower",
    broadcaster_user_id: identity.broadcasterId,
    followed_at: "2026-12-17T11:05:00Z"
  };
  const followSub = {
    type: "channel.follow",
    condition: { broadcaster_user_id: identity.broadcasterId, moderator_user_id: identity.botId }
  };
  const staleFollowSub = {
    id: "sub-follow",
    type: "channel.follow",
    version: "2",
    status: "enabled",
    condition: followSub.condition,
    transport: { method: "webhook", callback: `${ORIGIN}/twitch` }
  };
  const env = createAdminEnv();

  // No saved flag at all (e.g. a stray subscription): events are ignored and the UI shows OFF.
  assert.equal(await resolveEventSubTrigger(followSub, followEvent, env, identity), null);
  const cookie = extractCookiePair(await unlockAdmin(env));
  const cfg = await (await authedRequest(env, "/admin/api/config", "GET", cookie, undefined,
    createMockTwitchFetch({ subs: [staleFollowSub] }))).json();
  assert.equal(cfg.features.find(f => f.id === "follows").enabled, false);

  // Explicit ON is required before anything is greeted.
  env.TWITCH_CONFIG.store.set(TWITCH_FEATURES_KEY, JSON.stringify({ follows: { enabled: true } }));
  assert.equal((await resolveEventSubTrigger(followSub, followEvent, env, identity))?.kind, "follow");

  // Twitch DELETE fails: the response is an error, but the flag is already OFF so nothing is greeted.
  const off = await authedRequest(env, "/admin/api/features/toggle", "POST", cookie, { featureId: "follows", enabled: false },
    createMockTwitchFetch({ subs: [staleFollowSub], failDelete: true }));
  assert.equal(off.status, 502);
  const offBody = await off.json();
  assert.equal(offBody.code, "unsubscribe_failed");
  assert.equal(offBody.enabled, false);
  assert.equal(JSON.parse(env.TWITCH_CONFIG.store.get(TWITCH_FEATURES_KEY)).follows.enabled, false);
  assert.equal(await resolveEventSubTrigger(followSub, followEvent, env, identity), null);
});

test("bot OAuth includes user:read:emotes by default, adds Follower Greeting scope on request, and preserves it on later re-authorization", async () => {
  const env = createAdminEnv();

  const followRedirect = await startOAuth(
    env,
    new URL(`${ORIGIN}/oauth/start?feature=follows&return_to=%2Fadmin%3Foauth%3Dok%26feature%3Dfollows%23follows`)
  );
  assert.equal(followRedirect.status, 302);
  const followUrl = new URL(followRedirect.headers.get("Location"));
  assert.deepEqual(
    followUrl.searchParams.get("scope").split(" ").sort(),
    ["moderator:read:followers", "user:bot", "user:read:chat", "user:read:emotes", "user:write:chat"]
  );
  const state = JSON.parse(env.TWITCH_TOKENS.store.get(`oauth_state:${followUrl.searchParams.get("state")}`));
  assert.equal(state.flow, "bot");
  assert.equal(state.returnTo, "/admin?oauth=ok&feature=follows#follows");

  const emotesRedirect = await startOAuth(
    env,
    new URL(`${ORIGIN}/oauth/start?feature=emotes&return_to=%2Fadmin%23experimental`)
  );
  assert.equal(emotesRedirect.status, 302);
  const emotesUrl = new URL(emotesRedirect.headers.get("Location"));
  assert.equal(
    emotesUrl.searchParams.get("scope"),
    "user:read:chat user:write:chat user:bot user:read:emotes"
  );

  assert.equal((await startOAuth(env, new URL(`${ORIGIN}/oauth/start?feature=unknown`))).status, 400);

  // Plain Core re-authorization without a stored feature scope asks for chat + emote scopes.
  const plain = new URL((await startOAuth(env, new URL(`${ORIGIN}/oauth/start`))).headers.get("Location"));
  assert.equal(plain.searchParams.get("scope"), "user:read:chat user:write:chat user:bot user:read:emotes");

  // Once the bot holds moderator:read:followers, a Core re-authorization keeps it.
  env.TWITCH_TOKENS.store.set("bot_oauth", JSON.stringify({
    access_token: "bot-oauth-token-never-leak",
    scope: ["user:read:chat", "user:write:chat", "user:bot", "moderator:read:followers", "something:else"]
  }));
  const kept = new URL((await startOAuth(env, new URL(`${ORIGIN}/oauth/start`))).headers.get("Location"));
  assert.equal(
    kept.searchParams.get("scope"),
    "user:read:chat user:write:chat user:bot user:read:emotes moderator:read:followers"
  );
});

test("re-enabling Point Redemption reuses Twitch's existing subscription instead of failing with HTTP 409", async () => {
  const chatSub = {
    id: "sub-chat",
    type: "channel.chat.message",
    version: "1",
    status: "enabled",
    condition: { broadcaster_user_id: identity.broadcasterId, user_id: identity.botId },
    transport: { method: "webhook", callback: `${ORIGIN}/twitch` }
  };
  // Twitch echoes the optional reward_id back as an empty string.
  const redemptionSub = {
    id: "sub-redemption",
    type: "channel.channel_points_custom_reward_redemption.add",
    version: "1",
    status: "enabled",
    condition: { broadcaster_user_id: identity.broadcasterId, reward_id: "" },
    transport: { method: "webhook", callback: `${ORIGIN}/twitch` }
  };
  const env = createAdminEnv();
  const cookie = extractCookiePair(await unlockAdmin(env));

  const off = await authedRequest(env, "/admin/api/features/toggle", "POST", cookie, { featureId: "redemptions", enabled: false },
    createMockTwitchFetch({ subs: [chatSub, redemptionSub] }));
  assert.equal(off.status, 200);

  // 1. Existing subscription with reward_id "" is recognised: no POST at all.
  const posts = [];
  const base = createMockTwitchFetch({ subs: [chatSub, redemptionSub], conflictTypes: [redemptionSub.type] });
  const recording = async (url, init = {}) => {
    if (init.method === "POST" && String(url).includes("/eventsub/subscriptions")) posts.push(init.body);
    return base(url, init);
  };
  const on = await authedRequest(env, "/admin/api/features/toggle", "POST", cookie, { featureId: "redemptions", enabled: true }, recording);
  assert.equal(on.status, 200);
  assert.equal((await on.json()).subscription.id, "sub-redemption");
  assert.equal(posts.length, 0);
  assert.equal(JSON.parse(env.TWITCH_CONFIG.store.get(TWITCH_FEATURES_KEY)).redemptions.enabled, true);

  // 2. Even if matching misses it, a Twitch 409 is resolved by re-reading and reusing the subscription.
  const oddSub = { ...redemptionSub, condition: { broadcaster_user_id: identity.broadcasterId, reward_id: "something-else" } };
  const again = await authedRequest(env, "/admin/api/features/toggle", "POST", cookie, { featureId: "redemptions", enabled: true },
    createMockTwitchFetch({ subs: [chatSub, oddSub], conflictTypes: [redemptionSub.type] }));
  assert.equal(again.status, 200);
  assert.equal((await again.json()).subscription.id, "sub-redemption");
});

test("/admin clearly reports Wrangler env vs KV identity ownership and rejects silent KV overwrite when env vars control identity", async () => {
  // Case 1: Manual mode — explicit Wrangler env vars control identity.
  const envMode = createAdminEnv({ MODULE_EMOTES: "disabled" });
  const envCookie = extractCookiePair(await unlockAdmin(envMode));
  const envCfgRes = await authedRequest(envMode, "/admin/api/config", "GET", envCookie, undefined, createMockTwitchFetch());
  assert.equal(envCfgRes.status, 200);
  const envCfg = await envCfgRes.json();
  assert.equal(envCfg.identity.configured, true);
  assert.equal(envCfg.identity.source, "env");
  assert.equal(envCfg.identity.editableInKv, false);
  assert.equal(envCfg.redirectUri.source, "env");
  assert.equal(envCfg.modules.emotesEnabled, false);

  const blockedSave = await authedRequest(envMode, "/admin/api/identity", "POST", envCookie, {
    broadcasterLogin: "other_streamer",
    botLogin: "other_bot"
  }, createMockTwitchFetch());
  assert.equal(blockedSave.status, 409);
  assert.match((await blockedSave.json()).error, /Wrangler environment variables/);
  assert.equal(envMode.TWITCH_CONFIG.store.has("identity"), false);

  // Case 2: Wizard/KV mode — placeholders or omitted identity vars allow KV editing in /admin.
  const kvMode = createAdminEnv({
    TWITCH_BROADCASTER_ID: "REPLACE_WITH_BROADCASTER_NUMERIC_ID",
    TWITCH_BROADCASTER_LOGIN: "replace_with_channel_login",
    TWITCH_BOT_ID: "REPLACE_WITH_BOT_NUMERIC_ID",
    TWITCH_BOT_LOGIN: "replace_with_bot_login",
    TWITCH_REDIRECT_URI: "https://your-twitch-worker.your-subdomain.workers.dev/oauth/callback"
  });
  const kvCookie = extractCookiePair(await unlockAdmin(kvMode));
  const kvCfgBeforeRes = await authedRequest(kvMode, "/admin/api/config", "GET", kvCookie, undefined, createMockTwitchFetch());
  assert.equal(kvCfgBeforeRes.status, 200);
  const kvCfgBefore = await kvCfgBeforeRes.json();
  assert.equal(kvCfgBefore.identity.configured, false);
  assert.equal(kvCfgBefore.identity.source, "none");
  assert.equal(kvCfgBefore.identity.editableInKv, true);
  assert.equal(kvCfgBefore.redirectUri.source, "auto");
  assert.equal(kvCfgBefore.redirectUri.value, `${ORIGIN}/oauth/callback`);

  const kvSaveRes = await authedRequest(kvMode, "/admin/api/identity", "POST", kvCookie, {
    broadcasterLogin: identity.broadcasterLogin,
    botLogin: identity.botLogin
  }, createMockTwitchFetch());
  assert.equal(kvSaveRes.status, 200);
  assert.equal(kvMode.TWITCH_CONFIG.store.has("identity"), true);

  const kvCfgAfterRes = await authedRequest(kvMode, "/admin/api/config", "GET", kvCookie, undefined, createMockTwitchFetch());
  assert.equal(kvCfgAfterRes.status, 200);
  const kvCfgAfter = await kvCfgAfterRes.json();
  assert.equal(kvCfgAfter.identity.configured, true);
  assert.equal(kvCfgAfter.identity.source, "kv");
  assert.equal(kvCfgAfter.identity.editableInKv, true);
  assert.equal(kvCfgAfter.redirectUri.source, "kv");
});

test("Break Reminder /admin lifecycle: default ON, toggle without EventSub, configurable settings, kill switch, and KV repair", async () => {
  const env = createAdminEnv();
  const cookie = extractCookiePair(await unlockAdmin(env));
  const mockFetch = createMockTwitchFetch();

  // 1. Default state: ON by default, non-EventSub, sensible defaults provided.
  const initial = await (await authedRequest(env, "/admin/api/config", "GET", cookie, undefined, mockFetch)).json();
  const remFeature = initial.features.find(f => f.id === "reminders");
  assert.equal(remFeature.enabled, true);
  assert.equal(remFeature.locked, false);
  assert.equal(remFeature.setupComplete, true);
  assert.equal(remFeature.eventSub, null);
  assert.equal(initial.modules.remindersEnabled, true);
  assert.equal(initial.reminders.config, null);
  assert.equal(initial.reminders.defaultConfig.intervalMinutes, 30);
  assert.equal(initial.reminders.defaultConfig.language, "English");
  assert.ok(initial.reminders.defaultConfig.instructions.length > 20);

  // 2. Rejects invalid reminder settings.
  for (const invalid of [
    { intervalMinutes: 2, language: "English", instructions: "Stretch!" },
    { intervalMinutes: 300, language: "English", instructions: "Stretch!" },
    { intervalMinutes: 30, language: "Spanish", instructions: "Stretch!" },
    { intervalMinutes: 30, language: "English", instructions: "   " }
  ]) {
    const bad = await authedRequest(env, "/admin/api/reminders", "PUT", cookie, { config: invalid });
    assert.equal(bad.status, 400);
  }

  // 3. Saves valid custom settings and reloads them in /admin/api/config.
  const saveRes = await authedRequest(env, "/admin/api/reminders", "PUT", cookie, {
    config: {
      intervalMinutes: 20,
      language: "Japanese",
      instructions: "Remind viewers to drink water and relax their shoulders."
    }
  });
  assert.equal(saveRes.status, 200);
  assert.deepEqual((await saveRes.json()).config, {
    intervalMinutes: 20,
    language: "Japanese",
    instructions: "Remind viewers to drink water and relax their shoulders."
  });

  const reloaded = await (await authedRequest(env, "/admin/api/config", "GET", cookie, undefined, mockFetch)).json();
  assert.equal(reloaded.features.find(f => f.id === "reminders").enabled, true);
  assert.deepEqual(reloaded.reminders.config, {
    intervalMinutes: 20,
    language: "Japanese",
    instructions: "Remind viewers to drink water and relax their shoulders."
  });

  // 4. Toggling OFF pauses Break Reminder without calling Twitch while preserving saved settings.
  const neverFetch = async () => { throw new Error("Break Reminder toggle must not contact Twitch"); };
  const offRes = await authedRequest(env, "/admin/api/features/toggle", "POST", cookie, { featureId: "reminders", enabled: false }, neverFetch);
  assert.equal(offRes.status, 200);
  assert.equal(JSON.parse(env.TWITCH_CONFIG.store.get(TWITCH_FEATURES_KEY)).reminders.enabled, false);
  assert.ok(env.TWITCH_CONFIG.store.get("reminders"), "saved settings are preserved when switched off");

  // 5. Toggling back ON requires zero Twitch API calls and persists flag in KV.
  const onRes = await authedRequest(env, "/admin/api/features/toggle", "POST", cookie, { featureId: "reminders", enabled: true }, neverFetch);
  assert.equal(onRes.status, 200);
  assert.deepEqual(await onRes.json(), { ok: true, featureId: "reminders", enabled: true });
  assert.equal(JSON.parse(env.TWITCH_CONFIG.store.get(TWITCH_FEATURES_KEY)).reminders.enabled, true);

  // 6. MODULE_REMINDERS="disabled" acts as a hard kill switch (HTTP 409 env_disabled).
  const disabledEnv = createAdminEnv({ MODULE_REMINDERS: "disabled", TWITCH_CONFIG: env.TWITCH_CONFIG });
  const disabledCfg = await (await authedRequest(disabledEnv, "/admin/api/config", "GET", cookie, undefined, mockFetch)).json();
  assert.equal(disabledCfg.modules.remindersEnabled, false);
  assert.equal(disabledCfg.features.find(f => f.id === "reminders").envDisabled, true);
  assert.equal(disabledCfg.features.find(f => f.id === "reminders").enabled, false);
  const blockedToggle = await authedRequest(disabledEnv, "/admin/api/features/toggle", "POST", cookie, { featureId: "reminders", enabled: true }, neverFetch);
  assert.equal(blockedToggle.status, 409);
  assert.equal((await blockedToggle.json()).code, "env_disabled");

  // 7. Corrupt KV JSON is surfaced cleanly for raw JSON repair.
  env.TWITCH_CONFIG.store.set("reminders", "{not-json");
  const corrupt = await (await authedRequest(env, "/admin/api/config", "GET", cookie, undefined, mockFetch)).json();
  assert.ok(corrupt.reminders.error);
  assert.equal(corrupt.reminders.raw, "{not-json");
});

test("Core master switch kills all features at runtime and in /admin/api/config, and restores them when turned back ON", async () => {
  const subs = [
    {
      id: "sub-chat",
      type: "channel.chat.message",
      version: "1",
      status: "enabled",
      condition: { broadcaster_user_id: identity.broadcasterId, user_id: identity.botId },
      transport: { method: "webhook", callback: `${ORIGIN}/twitch` }
    },
    {
      id: "sub-red",
      type: "channel.channel_points_custom_reward_redemption.add",
      version: "1",
      status: "enabled",
      condition: { broadcaster_user_id: identity.broadcasterId },
      transport: { method: "webhook", callback: `${ORIGIN}/twitch` }
    },
    {
      id: "sub-follow",
      type: "channel.follow",
      version: "2",
      status: "enabled",
      condition: { broadcaster_user_id: identity.broadcasterId, moderator_user_id: identity.botId },
      transport: { method: "webhook", callback: `${ORIGIN}/twitch` }
    }
  ];
  const env = createAdminEnv({
    TWITCH_CONFIG: createMockKv({
      instructions: "Be friendly.",
      emotes: JSON.stringify({ sampleCheer: "Cheering!" }),
      redemptions: JSON.stringify({ hihi: { prompt: "Say hi!", language: "auto", enabled: true } }),
      features: JSON.stringify({
        redemptions: { enabled: true },
        follows: { enabled: true },
        reminders: { enabled: true }
      })
    })
  });
  const cookie = extractCookiePair(await unlockAdmin(env));
  const mockFetch = createMockTwitchFetch({ subs });

  // Turn Core OFF (master kill switch) — zero Twitch API calls required.
  const neverFetch = async () => { throw new Error("Core kill switch toggle must not contact Twitch"); };
  const offRes = await authedRequest(env, "/admin/api/features/toggle", "POST", cookie, { featureId: "core", enabled: false }, neverFetch);
  assert.equal(offRes.status, 200);
  assert.deepEqual(await offRes.json(), { ok: true, featureId: "core", enabled: false });

  // /admin/api/config reports every feature disabled while preserving saved flagEnabled states.
  const offCfg = await (await authedRequest(env, "/admin/api/config", "GET", cookie, undefined, mockFetch)).json();
  for (const feat of offCfg.features) {
    assert.equal(feat.enabled, false, `expected ${feat.id} disabled while Core is OFF`);
    if (feat.id !== "core") {
      assert.equal(feat.flagEnabled, true, `expected ${feat.id} saved flagEnabled preserved`);
      assert.equal(feat.pausedByCore, true, `expected ${feat.id} marked pausedByCore`);
    }
  }
  assert.equal(offCfg.emotes.usage.enabled, false);

  // Runtime: all triggers, modules, reminders, emotes, and delivery are killed while Core is OFF.
  const chatSub = { type: "channel.chat.message", condition: { broadcaster_user_id: identity.broadcasterId, user_id: identity.botId } };
  const mentionEvent = {
    broadcaster_user_id: identity.broadcasterId,
    chatter_user_id: "222",
    chatter_user_login: "viewer",
    message_id: "m-kill-1",
    message: { text: `@${identity.botLogin} hi sampleCheer` }
  };
  const ordinaryEvent = { ...mentionEvent, message_id: "m-kill-2", message: { text: "ordinary chat" } };
  const redSub = { type: "channel.channel_points_custom_reward_redemption.add", condition: { broadcaster_user_id: identity.broadcasterId } };
  const redEvent = { id: "red-kill", broadcaster_user_id: identity.broadcasterId, user_id: "222", user_login: "viewer", reward: { id: "r1", title: "hihi" } };
  const folSub = { type: "channel.follow", condition: { broadcaster_user_id: identity.broadcasterId, moderator_user_id: identity.botId } };
  const folEvent = { user_id: "333", user_login: "new_fan", broadcaster_user_id: identity.broadcasterId, followed_at: "2026-12-20T00:00:00Z" };

  assert.equal(await resolveEventSubTrigger(chatSub, mentionEvent, env, identity), null);
  assert.equal(await resolveEventSubTrigger(chatSub, ordinaryEvent, env, identity), null);
  assert.equal(await resolveEventSubTrigger(redSub, redEvent, env, identity), null);
  assert.equal(await resolveEventSubTrigger(folSub, folEvent, env, identity), null);
  assert.equal(await createRedemptionsModule(env).matchReward({ id: "r1", title: "hihi" }), null);
  assert.deepEqual(await createEmotesModule(env).matchForMessage(["sampleCheer"]), {});
  assert.equal(await createEmotesModule(env).resolveForMessage(["sampleCheer"]), null);
  assert.equal(await createEmotesModule(env).loadInstructions(), "");
  assert.equal(await isEmoteUsageEnabled(env), false);
  assert.deepEqual(await runReminderCheck(env), { skipped: true, reason: "disabled" });

  // Even outbound deliverReply refuses to post to Twitch when Core is OFF.
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("must not send Twitch chat message when Core is OFF"); };
  try {
    const delivered = await deliverReply(env, {
      platform: "twitch",
      channelId: identity.broadcasterId,
      messageId: "m-kill-delivery",
      username: "viewer",
      text: "hello!"
    });
    assert.deepEqual(delivered, { delivered: true, duplicate: false, twitchMessageId: null });
  } finally {
    globalThis.fetch = oldFetch;
  }

  // Turn Core back ON: all previously enabled features resume automatically.
  const onRes = await authedRequest(env, "/admin/api/features/toggle", "POST", cookie, { featureId: "core", enabled: true }, neverFetch);
  assert.equal(onRes.status, 200);
  const onCfg = await (await authedRequest(env, "/admin/api/config", "GET", cookie, undefined, mockFetch)).json();
  for (const feat of onCfg.features) {
    assert.equal(feat.enabled, true, `expected ${feat.id} restored when Core turns back ON`);
    assert.equal(feat.pausedByCore, false);
  }
  assert.equal((await resolveEventSubTrigger(chatSub, mentionEvent, env, identity))?.kind, "mention");
  assert.equal((await resolveEventSubTrigger(redSub, redEvent, env, identity))?.kind, "redemption");
  assert.equal((await resolveEventSubTrigger(folSub, folEvent, env, identity))?.kind, "follow");
  assert.deepEqual(await createEmotesModule(env).matchForMessage(["sampleCheer"]), { sampleCheer: "Cheering!" });
  assert.equal(await isEmoteUsageEnabled(env), true);
});

test("Mention Replies tab switch defaults ON, pauses @mention replies independently, and supports broadcaster OAuth ?feature=mentions", async () => {
  const chatSub = {
    id: "sub-chat",
    type: "channel.chat.message",
    version: "1",
    status: "enabled",
    condition: { broadcaster_user_id: identity.broadcasterId, user_id: identity.botId },
    transport: { method: "webhook", callback: `${ORIGIN}/twitch` }
  };
  const env = createAdminEnv({
    TWITCH_CONFIG: createMockKv({
      redemptions: JSON.stringify({ hihi: { prompt: "Say hi!", language: "auto", enabled: true } })
    })
  });
  const cookie = extractCookiePair(await unlockAdmin(env));
  const mockFetch = createMockTwitchFetch({ subs: [chatSub] });

  const mentionRedirect = await startBroadcasterOAuth(
    env,
    new URL(`${ORIGIN}/oauth/broadcaster/start?feature=mentions&return_to=/admin%3Foauth%3Dok%26feature%3Dmentions%23mentions`)
  );
  assert.equal(mentionRedirect.status, 302);
  assert.equal(new URL(mentionRedirect.headers.get("Location")).searchParams.get("scope"), "channel:bot");

  const subObj = { type: "channel.chat.message", condition: chatSub.condition };
  const mentionEvent = {
    broadcaster_user_id: identity.broadcasterId,
    chatter_user_id: "222",
    chatter_user_login: "viewer",
    message_id: "m-1",
    message: { text: `@${identity.botLogin} hello!` }
  };
  const ordinaryEvent = {
    broadcaster_user_id: identity.broadcasterId,
    chatter_user_id: "222",
    chatter_user_login: "viewer",
    message_id: "m-2",
    message: { text: "just chatting" }
  };

  // Default ON: mentions resolve normally.
  assert.equal((await resolveEventSubTrigger(subObj, mentionEvent, env, identity))?.kind, "mention");

  // Switch Mention Replies OFF: @mentions are dropped, ordinary chat and redemptions keep working.
  const offRes = await authedRequest(env, "/admin/api/features/toggle", "POST", cookie, { featureId: "mentions", enabled: false }, mockFetch);
  assert.equal(offRes.status, 200);
  assert.equal(JSON.parse(env.TWITCH_CONFIG.store.get(TWITCH_FEATURES_KEY)).mentions.enabled, false);
  assert.equal(await resolveEventSubTrigger(subObj, mentionEvent, env, identity), null);
  assert.equal((await resolveEventSubTrigger(subObj, ordinaryEvent, env, identity))?.kind, "chat");
  assert.ok(await createRedemptionsModule(env).matchReward({ id: "r1", title: "hihi" }));

  // Switch Mention Replies back ON: reuses active channel.chat.message EventSub and resumes replies.
  const onRes = await authedRequest(env, "/admin/api/features/toggle", "POST", cookie, { featureId: "mentions", enabled: true }, mockFetch);
  assert.equal(onRes.status, 200);
  assert.equal(JSON.parse(env.TWITCH_CONFIG.store.get(TWITCH_FEATURES_KEY)).mentions.enabled, true);
  assert.equal((await resolveEventSubTrigger(subObj, mentionEvent, env, identity))?.kind, "mention");

  // Turning ON without EventSub permission returns 409 missing_permission with broadcaster + bot scopes.
  const deniedFetch = createMockTwitchFetch({ subs: [], denyTypes: ["channel.chat.message"] });
  const denied = await authedRequest(env, "/admin/api/features/toggle", "POST", cookie, { featureId: "mentions", enabled: true }, deniedFetch);
  assert.equal(denied.status, 409);
  const deniedBody = await denied.json();
  assert.equal(deniedBody.code, "missing_permission");
  assert.equal(deniedBody.eventSubType, "channel.chat.message");
  assert.deepEqual(deniedBody.permissions.map(p => p.targetAccount), ["broadcaster", "bot"]);
});

test("Emotes tab switch defaults ON, toggles understanding + replies together, respects MODULE_EMOTES=disabled, and omits blank channel emotes on save", async () => {
  const env = createAdminEnv({
    TWITCH_CONFIG: createMockKv({
      emotes: JSON.stringify({ sampleCheer: "Cheering!" })
    })
  });
  const cookie = extractCookiePair(await unlockAdmin(env));
  const mockFetch = createMockTwitchFetch();

  // Default ON: emotes module and emote usage are active.
  assert.deepEqual(await createEmotesModule(env).matchForMessage(["sampleCheer"]), { sampleCheer: "Cheering!" });
  assert.equal(await isEmoteUsageEnabled(env), true);

  // Switch Emotes OFF via /admin/api/features/toggle.
  const neverFetch = async () => { throw new Error("Emotes toggle must not contact Twitch"); };
  const offRes = await authedRequest(env, "/admin/api/features/toggle", "POST", cookie, { featureId: "emotes", enabled: false }, neverFetch);
  assert.equal(offRes.status, 200);
  assert.equal(JSON.parse(env.TWITCH_CONFIG.store.get(TWITCH_FEATURES_KEY)).emotes.enabled, false);
  assert.deepEqual(await createEmotesModule(env).matchForMessage(["sampleCheer"]), {});
  assert.equal(await createEmotesModule(env).resolveForMessage(["sampleCheer"]), null);
  assert.equal(await isEmoteUsageEnabled(env), false);
  assert.deepEqual(await loadTwitchEmotes(env), { sampleCheer: "Cheering!" }, "saved meanings stay intact when Emotes is off");

  // Switch Emotes back ON.
  const onRes = await authedRequest(env, "/admin/api/features/toggle", "POST", cookie, { featureId: "emotes", enabled: true }, neverFetch);
  assert.equal(onRes.status, 200);
  assert.deepEqual(await createEmotesModule(env).matchForMessage(["sampleCheer"]), { sampleCheer: "Cheering!" });
  assert.equal(await isEmoteUsageEnabled(env), true);

  // MODULE_EMOTES="disabled" blocks toggling ON with 409 env_disabled.
  const envDisabled = createAdminEnv({ MODULE_EMOTES: "disabled", TWITCH_CONFIG: env.TWITCH_CONFIG });
  const disabledCfg = await (await authedRequest(envDisabled, "/admin/api/config", "GET", cookie, undefined, mockFetch)).json();
  assert.equal(disabledCfg.features.find(f => f.id === "emotes").envDisabled, true);
  assert.equal(disabledCfg.features.find(f => f.id === "emotes").enabled, false);
  const blocked = await authedRequest(envDisabled, "/admin/api/features/toggle", "POST", cookie, { featureId: "emotes", enabled: true }, neverFetch);
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).code, "env_disabled");

  // Client draft helpers: auto-list channel emotes with empty meanings, omit blank channel emotes on save, and keep custom emotes.
  const dashHtml = await (await authedRequest(env, "/admin", "GET", cookie)).text();
  const script = dashHtml.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  const helpers = new Function("state", "EMOTE_CODE_RE", `
    ${script.match(/function buildEmoteDraft[\s\S]*?\n    \}\n/)[0]}
    ${script.match(/function emotesArrayToObject[\s\S]*?\n    \}\n/)[0]}
    ${script.match(/function sortEmoteDraft[\s\S]*?\n    \}\n/)[0]}
    return { buildEmoteDraft, emotesArrayToObject };
  `)(
    {
      emoteUsage: { catalogUsable: ["chanHi", "LUL"], usable: ["LUL"] },
      limits: { maxEmoteMeaning: 500 }
    },
    /^[A-Za-z0-9_]{2,64}$/
  );

  const draft = helpers.buildEmoteDraft(
    { chanHi: "Waving hello", LUL: "Laughing" },
    [
      { code: "chanHi", imageUrl: "https://static-cdn.jtvnw.net/1", emoteType: "follower", tier: "" },
      { code: "chanHype", imageUrl: "https://static-cdn.jtvnw.net/2", emoteType: "subscriptions", tier: "1000" }
    ]
  );
  assert.deepEqual(
    draft.map(item => ({ code: item.code, meaning: item.meaning, isChannel: item.isChannel })),
    [
      { code: "chanHi", meaning: "Waving hello", isChannel: true },
      { code: "LUL", meaning: "Laughing", isChannel: false },
      { code: "chanHype", meaning: "", isChannel: true }
    ]
  );
  // Saving omits chanHype (blank channel emote) without throwing, while keeping chanHi and LUL.
  assert.deepEqual(helpers.emotesArrayToObject(draft), {
    chanHi: "Waving hello",
    LUL: "Laughing"
  });
  // Custom emote with a code but empty meaning is still rejected.
  assert.throws(
    () => helpers.emotesArrayToObject([{ code: "Kappa", meaning: "   ", isChannel: false }]),
    /cannot be empty/
  );
});

test("POST /admin/api/reminders/sample sends an immediate sample reminder without touching D1 or requiring live stream, and enforces feature switches", async () => {
  const originalFetch = globalThis.fetch;
  const sentChatPayloads = [];
  const brainCalls = [];

  globalThis.fetch = async (url, init) => {
    const href = String(url);
    if (href.includes("/helix/chat/messages")) {
      sentChatPayloads.push(JSON.parse(init.body));
      return Response.json({ data: [{ message_id: "tw-sample-1", is_sent: true }] });
    }
    throw new Error(`Unexpected Twitch fetch during sample reminder: ${href}`);
  };

  try {
    const env = createAdminEnv({
      TWITCH_CONFIG: createMockKv({
        instructions: "Be warm and friendly in Twitch chat."
      }),
      TWITCH_TOKENS: createMockKv({
        bot_oauth: JSON.stringify({
          access_token: "bot-oauth-token-never-leak",
          refresh_token: "bot-refresh-token-never-leak",
          expires_at: Date.now() + 600_000,
          scope: ["user:read:chat", "user:write:chat", "user:bot"]
        })
      }),
      TWITCH_REMINDERS_DB: {
        prepare() {
          throw new Error("sample reminder must not query or claim D1 slots");
        }
      },
      BRAIN_SERVICE: {
        async generateText(input) {
          brainCalls.push(input);
          return {
            text: "Time for a quick water break and shoulder stretch!",
            model: "test-gemini"
          };
        }
      }
    });
    const cookie = extractCookiePair(await unlockAdmin(env));

    // 1. Sends sample using provided form settings even while offline.
    const okRes = await authedRequest(env, "/admin/api/reminders/sample", "POST", cookie, {
      config: {
        intervalMinutes: 45,
        language: "Japanese",
        instructions: "Gently remind chat to drink water."
      }
    });
    assert.equal(okRes.status, 200);
    assert.deepEqual(await okRes.json(), {
      ok: true,
      delivered: true,
      text: "Time for a quick water break and shoulder stretch!",
      model: "test-gemini",
      twitchMessageId: "tw-sample-1"
    });
    assert.equal(brainCalls.length, 1);
    assert.equal(brainCalls[0].language, "Japanese");
    assert.match(brainCalls[0].prompt, /Gently remind chat to drink water\./);
    assert.equal(sentChatPayloads.length, 1);
    assert.equal(sentChatPayloads[0].message, "Time for a quick water break and shoulder stretch!");

    // 2. Rejects invalid config with HTTP 400.
    const badRes = await authedRequest(env, "/admin/api/reminders/sample", "POST", cookie, {
      config: { intervalMinutes: 30, language: "Spanish", instructions: "Hydrate!" }
    });
    assert.equal(badRes.status, 400);

    // 3. Rejects when Break Reminder is OFF (409 feature_disabled).
    await authedRequest(env, "/admin/api/features/toggle", "POST", cookie, { featureId: "reminders", enabled: false });
    const remOff = await authedRequest(env, "/admin/api/reminders/sample", "POST", cookie, {});
    assert.equal(remOff.status, 409);
    assert.equal((await remOff.json()).code, "feature_disabled");

    // 4. Rejects when Core is OFF (409 core_disabled).
    await authedRequest(env, "/admin/api/features/toggle", "POST", cookie, { featureId: "reminders", enabled: true });
    await authedRequest(env, "/admin/api/features/toggle", "POST", cookie, { featureId: "core", enabled: false });
    const coreOff = await authedRequest(env, "/admin/api/reminders/sample", "POST", cookie, {});
    assert.equal(coreOff.status, 409);
    assert.equal((await coreOff.json()).code, "core_disabled");

    // 5. Rejects when MODULE_REMINDERS="disabled" (409 env_disabled).
    const envDisabled = createAdminEnv({ MODULE_REMINDERS: "disabled" });
    const modOff = await authedRequest(envDisabled, "/admin/api/reminders/sample", "POST", cookie, {});
    assert.equal(modOff.status, 409);
    assert.equal((await modOff.json()).code, "env_disabled");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("/admin Point Redemption reads channel custom rewards from Twitch, groups them, matches ID/title rules, and omits blank channel rewards on save", async () => {
  const baseFetch = createMockTwitchFetch({ subs: [] });

  // 1. Without a stored broadcaster redemptions token, config reports needs_auth and skips custom_rewards Helix calls.
  const noTokenEnv = createAdminEnv();
  const cookie1 = extractCookiePair(await unlockAdmin(noTokenEnv));
  const noTokenCfg = await (await authedRequest(noTokenEnv, "/admin/api/config", "GET", cookie1, undefined, baseFetch)).json();
  assert.equal(noTokenCfg.redemptions.channelRewardsStatus, "needs_auth");
  assert.equal(noTokenCfg.redemptions.channelRewardsChecked, false);
  assert.equal(noTokenCfg.redemptions.broadcasterTokenStored, false);
  assert.deepEqual(noTokenCfg.redemptions.channelRewards, []);

  // 2. With broadcaster_redemptions_oauth stored, config fetches GET /helix/channel_points/custom_rewards.
  const withTokenEnv = createAdminEnv({
    TWITCH_TOKENS: createMockKv({
      bot_oauth: JSON.stringify({
        access_token: "bot-token-1",
        refresh_token: "bot-refresh-1",
        expires_at: Date.now() + 3600_000
      }),
      [BROADCASTER_REDEMPTIONS_TOKEN_KEY]: JSON.stringify({
        access_token: "bc-red-token-1",
        refresh_token: "bc-red-refresh-1",
        expires_at: Date.now() + 3600_000,
        scope: ["channel:read:redemptions"],
        user_id: identity.broadcasterId
      })
    }),
    TWITCH_CONFIG: createMockKv({
      redemptions: JSON.stringify({
        "rw-uuid-1": { prompt: "Remind them to drink water!", language: "auto", enabled: true },
        "hihi": { prompt: "Greet cheerfully!", language: "Thai", enabled: true },
        "legacy-removed": { prompt: "Old manual rule", language: "auto", enabled: true }
      })
    })
  });
  const cookie2 = extractCookiePair(await unlockAdmin(withTokenEnv));
  const customRewardsFetch = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith("https://api.twitch.tv/helix/channel_points/custom_rewards")) {
      assert.equal(init.headers.Authorization, "Bearer bc-red-token-1");
      assert.equal(new URL(u).searchParams.get("broadcaster_id"), identity.broadcasterId);
      return Response.json({
        data: [
          {
            id: "rw-uuid-1",
            title: "Hydrate!",
            cost: 300,
            prompt: "Stay hydrated",
            background_color: "#6F58A8",
            is_enabled: true,
            is_paused: false,
            is_user_input_required: false,
            image: { url_2x: "https://static-cdn.jtvnw.net/custom-reward-images/hydrate-2.png" }
          },
          {
            id: "rw-uuid-2",
            title: "HiHi",
            cost: 100,
            prompt: "",
            background_color: "#9147FF",
            is_enabled: true,
            is_paused: false,
            is_user_input_required: false,
            default_image: { url_2x: "https://static-cdn.jtvnw.net/custom-reward-images/default-2.png" }
          },
          {
            id: "rw-uuid-3",
            title: "Ask Anything",
            cost: 500,
            prompt: "Type a question!",
            background_color: "#3C9A76",
            is_enabled: true,
            is_paused: true,
            is_user_input_required: true
          },
          {
            id: "rw-uuid-4",
            title: "Winter Special",
            cost: 1000,
            prompt: "",
            is_enabled: false,
            is_paused: false,
            is_user_input_required: false
          }
        ]
      });
    }
    return baseFetch(url, init);
  };

  const cfg = await (await authedRequest(withTokenEnv, "/admin/api/config", "GET", cookie2, undefined, customRewardsFetch)).json();
  assert.equal(cfg.redemptions.channelRewardsStatus, "ok");
  assert.equal(cfg.redemptions.channelRewardsChecked, true);
  assert.equal(cfg.redemptions.broadcasterTokenStored, true);
  assert.equal(cfg.redemptions.channelRewards.length, 4);

  // 3. Verify the rendered /admin script exposes valid reward draft, grouping, and save helpers.
  const dashRes = await handleAdminRequest(
    new Request(`${ORIGIN}/admin`, { headers: { Cookie: cookie2 } }),
    new URL(`${ORIGIN}/admin`),
    withTokenEnv
  );
  const dashHtml = await dashRes.text();
  assert.match(dashHtml, /id="redemptions-count-pill"/);
  assert.match(dashHtml, /id="redemptions-channel-summary"/);
  assert.match(dashHtml, /id="redemptions-auth-box"/);
  const script = dashHtml.match(/<script>([\s\S]*?)<\/script>/)?.[1] || "";
  assert.doesNotThrow(() => new Function(script), "admin dashboard inline JS must compile");

  const helperBlock = script.match(
    /const CHANNEL_REWARD_PLACEHOLDER =[\s\S]*?function rulesArrayToObject\(list\) \{[\s\S]*?\n    \}\n/
  )?.[0];
  assert.ok(helperBlock, "expected redemption draft/group/save helpers in admin script");
  const makeHelpers = new Function(
    "state",
    `${helperBlock}\nreturn { buildRedemptionDraft, groupRedemptionDraft, rulesArrayToObject, hasConfiguredPrompts, summarizeRulePrompts, summarizeRedemptionReplies };`
  );
  const {
    buildRedemptionDraft,
    groupRedemptionDraft,
    rulesArrayToObject,
    summarizeRulePrompts,
    summarizeRedemptionReplies
  } = makeHelpers({
    limits: { maxPromptLength: 1000 }
  });

  // Reply summary labels: "No reply", "1 reply", "N replies · ..." while Follower Greeting keeps "prompt(s)".
  assert.equal(summarizeRedemptionReplies([]), "No reply");
  assert.equal(summarizeRedemptionReplies([{ prompt: "", pct: 100 }]), "No reply");
  assert.equal(summarizeRedemptionReplies([{ prompt: "   ", pct: 50 }, { prompt: "", pct: 50 }]), "No reply");
  assert.equal(summarizeRedemptionReplies([{ prompt: "Greet cheerfully!", pct: 100 }]), "1 reply");
  assert.equal(
    summarizeRedemptionReplies([{ prompt: "Variant A", pct: 70 }, { prompt: "Variant B", pct: 30 }]),
    "2 replies · 70% / 30%"
  );
  assert.equal(summarizeRulePrompts([{ prompt: "Welcome!", pct: 100 }]), "1 prompt");
  assert.equal(
    summarizeRulePrompts([{ prompt: "A", pct: 70 }, { prompt: "B", pct: 30 }]),
    "2 prompts · 70% / 30%"
  );

  // Removed card clutter strings do not appear in the Point Redemption UI markup/styles.
  assert.doesNotMatch(dashHtml, /Twitch description:/);
  assert.doesNotMatch(dashHtml, /Reward ID:/);
  assert.doesNotMatch(dashHtml, /"Text input"/);
  assert.doesNotMatch(dashHtml, /reward-channel-meta|reward-twitch-prompt/);

  const draft = buildRedemptionDraft(cfg.redemptions.rules, cfg.redemptions.channelRewards);
  const grouped = groupRedemptionDraft(draft);

  // Groups: Active Channel Rewards (configured first by cost: HiHi 100, Hydrate! 300; then unconfigured: Ask Anything 500)
  //         Disabled on Twitch (Winter Special 1000)
  //         Custom / Other (legacy-removed)
  assert.deepEqual(
    grouped.map(g => ({
      key: g.key,
      label: g.label,
      items: g.entries.map(e => ({ key: e.item.key, title: e.item.title, isChannel: e.item.isChannel }))
    })),
    [
      {
        key: "active",
        label: "Active Channel Rewards",
        items: [
          { key: "rw-uuid-2", title: "HiHi", isChannel: true },
          { key: "rw-uuid-1", title: "Hydrate!", isChannel: true },
          { key: "rw-uuid-3", title: "Ask Anything", isChannel: true }
        ]
      },
      {
        key: "disabled",
        label: "Disabled on Twitch",
        items: [
          { key: "rw-uuid-4", title: "Winter Special", isChannel: true }
        ]
      },
      {
        key: "custom",
        label: "Custom / Other",
        items: [
          { key: "legacy-removed", title: "", isChannel: false }
        ]
      }
    ]
  );

  // Render an expanded channel reward card and verify it omits Reward ID, Text input, and Twitch description.
  const renderBlock = script.match(
    /const CHANNEL_REWARD_PLACEHOLDER =[\s\S]*?function renderRedemptionCard\(rule, index\) \{[\s\S]*?\n    \}\n/
  )?.[0];
  assert.ok(renderBlock, "expected renderRedemptionCard in admin script");
  const makeFakeEl = (tag) => {
    const el = {
      tagName: tag.toUpperCase(),
      className: "",
      textContent: "",
      value: "",
      title: "",
      disabled: false,
      style: {},
      children: [],
      attributes: {},
      classList: {
        toggle() {},
        add() {},
        remove() {}
      },
      setAttribute(k, v) { this.attributes[k] = v; },
      addEventListener() {},
      appendChild(child) { this.children.push(child); return child; },
      append(...nodes) { this.children.push(...nodes); }
    };
    return el;
  };
  const collectText = (node) => {
    if (typeof node === "string") return node;
    const parts = [];
    if (node.textContent) parts.push(node.textContent);
    for (const child of node.children || []) parts.push(collectText(child));
    return parts.join(" ");
  };
  const fakeDoc = {
    createElement: makeFakeEl,
    getElementById: () => null
  };
  const { renderRedemptionCard } = new Function(
    "state",
    "document",
    "renderRedemptions",
    `${renderBlock}\nreturn { renderRedemptionCard };`
  )(
    {
      limits: { maxPromptLength: 1000, maxWeightedPrompts: 20 },
      draft: { redemptions: draft },
      channelRewards: cfg.redemptions.channelRewards,
      channelRewardsMeta: { status: "ok" },
      config: { accounts: { broadcaster: { login: "streamer" } } }
    },
    fakeDoc,
    () => {}
  );

  const askCard = renderRedemptionCard({ ...draft.find(r => r.key === "rw-uuid-3"), expanded: true }, 2);
  const askText = collectText(askCard);
  assert.match(askText, /Ask Anything/);
  assert.match(askText, /500 pts/);
  assert.match(askText, /Paused/);
  assert.match(askText, /No reply/);
  assert.doesNotMatch(askText, /Not configured|Text input|Twitch description|Type a question!|Reward ID|rw-uuid-3/);

  const hiCard = renderRedemptionCard({ ...draft.find(r => r.key === "rw-uuid-2"), expanded: true }, 0);
  const hiText = collectText(hiCard);
  assert.match(hiText, /HiHi/);
  assert.match(hiText, /100 pts/);
  assert.match(hiText, /1 reply/);
  assert.doesNotMatch(hiText, /1 prompt|Reward ID|rw-uuid-2/);

  const multiCard = renderRedemptionCard({
    ...draft.find(r => r.key === "rw-uuid-1"),
    prompts: [{ prompt: "Drink water!", pct: 70 }, { prompt: "Hydration check!", pct: 30 }],
    expanded: false
  }, 1);
  const multiText = collectText(multiCard);
  assert.match(multiText, /Hydrate!/);
  assert.match(multiText, /300 pts/);
  assert.match(multiText, /2 replies · 70% \/ 30%/);
  assert.doesNotMatch(multiText, /prompts|Stay hydrated|rw-uuid-1/);

  // Saving omits unconfigured channel rewards (rw-uuid-3, rw-uuid-4), upgrades title-matched "hihi" to UUID "rw-uuid-2",
  // preserves language metadata, and preserves unmatched custom rules.
  const savedPayload = rulesArrayToObject(draft);
  assert.deepEqual(savedPayload, {
    "rw-uuid-2": { prompt: "Greet cheerfully!", language: "Thai", enabled: true },
    "rw-uuid-1": { prompt: "Remind them to drink water!", language: "auto", enabled: true },
    "legacy-removed": { prompt: "Old manual rule", language: "auto", enabled: true }
  });
});

test("admin dashboard uses Copy Login URL with bot-account hint and consistent button/a.btn heights", async () => {
  const env = createAdminEnv();
  const unlock = await unlockAdmin(env);
  const cookie = extractCookiePair(unlock);

  const pageRes = await authedRequest(env, "/admin", "GET", cookie);
  assert.equal(pageRes.status, 200);
  const html = await pageRes.text();

  // Button and anchor-button sizing rules must match so Reconnect and Copy Login URL align evenly.
  assert.match(html, /button,\s*a\.btn\s*\{[^}]*margin:\s*0;[^}]*line-height:\s*1\.25;/s);
  assert.match(html, /button\.small,\s*a\.btn\.small\s*\{\s*padding:\s*6px 10px;\s*font-size:\s*0\.82rem;\s*\}/);

  // Bot OAuth copy buttons use "Copy Login URL" consistently with a clear bot-account/Incognito hint.
  assert.match(html, /Copy Login URL/);
  assert.doesNotMatch(html, /Copy Incognito Link|Copy for Incognito/);
  assert.match(html, /id="emote-usage-copy-btn"[^>]*>Copy Login URL<\/button>/);
  assert.match(html, /Sign in with your bot Twitch account/);
  assert.match(html, /Open the copied URL in an Incognito window so your streamer session stays signed in\./);

  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script);
  assert.doesNotThrow(() => new Function(script), "dashboard script must remain valid JS");
});

