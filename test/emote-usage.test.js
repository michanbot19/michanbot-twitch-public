import test from "node:test";
import assert from "node:assert/strict";
import { identity, identityEnv } from "./support/twitch-identity.js";
import {
  BOT_EMOTES_SCOPE,
  EMOTE_USAGE_HEADING,
  EmoteScopeMissingError,
  TWITCH_EMOTE_USAGE_KEY,
  applyEmoteUsageToReply,
  buildEmoteUsagePolicy,
  emoteCatalogCacheKey,
  fetchTwitchEmoteCatalog,
  formatEmoteUsageInstructions,
  isEmoteUsageEnabled,
  loadEmoteUsageFlag,
  loadTwitchEmoteCatalog,
  prepareOutgoingEmoteText,
  resetEmoteCatalogMemoryCache,
  resolveEmoteUsagePolicy
} from "../src/emotes/usage.ts";
import { formatSupplementaryEmoteContext } from "../src/emotes.ts";
import {
  MAX_PLATFORM_INSTRUCTIONS_LENGTH,
  composeTwitchInstructionsWithEmoteUsage
} from "../src/platform-instructions.ts";
import { getTwitchChatInstructions } from "../src/stream-context.ts";
import { deliverReply } from "../src/delivery/service.ts";
import { handleAdminRequest } from "../src/admin.ts";

const glossary = Object.freeze({
  sampleLove: "Hearts; affection.",
  sampleHihi: "Giggling hello.",
  sampleSub: "Subscriber-only hype.",
  LUL: "Laughing.",
  sampleGone: "Deleted emote."
});

const catalogFollowing = Object.freeze({
  usable: ["sampleLove", "sampleHihi", "LUL", "Kappa"],
  restricted: ["sampleSub", "sampleBits"],
  lockedFollower: [],
  fetchedAt: 0
});

const catalogNotFollowing = Object.freeze({
  usable: ["LUL", "Kappa"],
  restricted: ["sampleLove", "sampleHihi", "sampleSub", "sampleBits"],
  lockedFollower: ["sampleLove", "sampleHihi"],
  fetchedAt: 0
});

function memoryKv(initial = {}) {
  const store = new Map(Object.entries(initial));
  const puts = [];
  return {
    store,
    puts,
    async get(key, type) {
      const value = store.get(key) ?? null;
      if (value === null) return null;
      return type === "json" ? JSON.parse(value) : value;
    },
    async put(key, value, options) {
      puts.push({ key, value, options });
      store.set(key, value);
    },
    async delete(key) {
      store.delete(key);
    }
  };
}

function twitchEmoteFetch(calls = [], options = {}) {
  const {
    following = true,
    unlockedSub = false,
    includeOtherChannelFollower = false,
    userEmotesStatus = 200,
    paginated = false,
    loopCursor = false
  } = options;

  return async (url, init = {}) => {
    const u = String(url);
    calls.push(u);
    const parsed = new URL(u);

    if (u.startsWith("https://api.twitch.tv/helix/chat/emotes/user")) {
      assert.equal(parsed.searchParams.get("user_id"), identity.botId);
      assert.equal(parsed.searchParams.get("broadcaster_id"), identity.broadcasterId);
      if (userEmotesStatus !== 200) {
        return new Response(JSON.stringify({ status: userEmotesStatus }), { status: userEmotesStatus });
      }

      const after = parsed.searchParams.get("after") || "";
      if (paginated) {
        if (!after) {
          return Response.json({
            data: [{ id: "1", name: "LUL", emote_type: "globals", owner_id: "0" }],
            pagination: { cursor: "page-2" }
          });
        }
        if (after === "page-2") {
          const data = following
            ? [{ id: "a", name: "sampleLove", emote_type: "follower", owner_id: identity.broadcasterId }]
            : [];
          return Response.json({
            data,
            pagination: loopCursor ? { cursor: "page-2" } : {}
          });
        }
      }

      const userItems = [
        { id: "1", name: "LUL", emote_type: "globals", owner_id: "0" },
        { id: "2", name: "Kappa", emote_type: "globals", owner_id: "0" }
      ];
      if (following) {
        userItems.push(
          { id: "a", name: "sampleLove", emote_type: "follower", owner_id: identity.broadcasterId },
          { id: "b", name: "sampleHihi", emote_type: "follower", owner_id: identity.broadcasterId }
        );
      }
      if (unlockedSub) {
        userItems.push({ id: "c", name: "sampleSub", emote_type: "subscriptions", owner_id: identity.broadcasterId });
      }
      if (includeOtherChannelFollower) {
        userItems.push({ id: "z", name: "sampleHihi", emote_type: "follower", owner_id: "999999999" });
      }
      return Response.json({ data: userItems, pagination: {} });
    }

    if (u.startsWith("https://api.twitch.tv/helix/chat/emotes")) {
      assert.equal(parsed.searchParams.get("broadcaster_id"), identity.broadcasterId);
      return Response.json({
        data: [
          { id: "a", name: "sampleLove", emote_type: "follower" },
          { id: "b", name: "sampleHihi", emote_type: "follower" },
          { id: "c", name: "sampleSub", emote_type: "subscriptions" },
          { id: "d", name: "sampleBits", emote_type: "bitstier" }
        ]
      });
    }

    if (u === "https://api.twitch.tv/helix/chat/messages") {
      return Response.json({ data: [{ is_sent: true, message_id: "sent-1" }] });
    }
    throw new Error(`unexpected fetch: ${u} ${init.method || "GET"}`);
  };
}

const quietLogger = { warn() {} };
const testHeaders = { Authorization: "Bearer test", "Client-Id": "client" };

test("emote replies flag is enabled by default and can be switched off", async () => {
  assert.equal(await loadEmoteUsageFlag({ TWITCH_CONFIG: memoryKv() }), true);
  assert.equal(await loadEmoteUsageFlag({ TWITCH_CONFIG: memoryKv({ [TWITCH_EMOTE_USAGE_KEY]: "not json" }) }), true);
  assert.equal(
    await loadEmoteUsageFlag({ TWITCH_CONFIG: memoryKv({ [TWITCH_EMOTE_USAGE_KEY]: JSON.stringify({ enabled: false }) }) }),
    false
  );
  assert.equal(
    await isEmoteUsageEnabled({ TWITCH_CONFIG: memoryKv(), MODULE_EMOTES: "disabled" }),
    false,
    "MODULE_EMOTES=disabled is a hard off switch"
  );
});

test("policy allows only Twitch-verified usable glossary emotes and blocks follower emotes when bot does not follow", () => {
  const followingPolicy = buildEmoteUsagePolicy(glossary, catalogFollowing);
  assert.deepEqual(Object.keys(followingPolicy.allowed).sort(), ["LUL", "sampleHihi", "sampleLove"]);
  for (const code of ["sampleSub", "sampleBits", "sampleGone"]) {
    assert.ok(followingPolicy.blocked.has(code), `${code} must be blocked`);
  }
  assert.equal(followingPolicy.blocked.has("Kappa"), false, "globals not in the glossary are left alone");

  const notFollowingPolicy = buildEmoteUsagePolicy(glossary, catalogNotFollowing);
  assert.deepEqual(Object.keys(notFollowingPolicy.allowed), ["LUL"]);
  for (const code of ["sampleLove", "sampleHihi", "sampleSub", "sampleBits", "sampleGone"]) {
    assert.ok(notFollowingPolicy.blocked.has(code), `${code} must be blocked when bot does not follow`);
  }

  const noCatalog = buildEmoteUsagePolicy(glossary, null);
  assert.deepEqual(Object.keys(noCatalog.allowed), []);
  assert.equal(noCatalog.blocked.size, Object.keys(glossary).length);
});

test("fetchTwitchEmoteCatalog verifies bot usability without assuming follow status", async () => {
  // Bot NOT following: follower emotes are restricted + tracked in lockedFollower; only globals are usable.
  const notFollowing = await fetchTwitchEmoteCatalog(
    testHeaders,
    identity.broadcasterId,
    identity.botId,
    twitchEmoteFetch([], { following: false }),
    1234
  );
  assert.deepEqual([...notFollowing.usable].sort(), ["Kappa", "LUL"]);
  assert.deepEqual([...notFollowing.lockedFollower].sort(), ["sampleHihi", "sampleLove"]);
  assert.deepEqual([...notFollowing.restricted].sort(), ["sampleBits", "sampleHihi", "sampleLove", "sampleSub"]);

  // Bot following: follower emotes are usable and lockedFollower is empty.
  const following = await fetchTwitchEmoteCatalog(
    testHeaders,
    identity.broadcasterId,
    identity.botId,
    twitchEmoteFetch([], { following: true }),
    1234
  );
  assert.deepEqual([...following.usable].sort(), ["Kappa", "LUL", "sampleHihi", "sampleLove"]);
  assert.deepEqual([...following.lockedFollower], []);
  assert.deepEqual([...following.restricted].sort(), ["sampleBits", "sampleSub"]);

  // Bot with an unlocked subscriber emote can use it even if not following.
  const unlocked = await fetchTwitchEmoteCatalog(
    testHeaders,
    identity.broadcasterId,
    identity.botId,
    twitchEmoteFetch([], { following: false, unlockedSub: true }),
    1234
  );
  assert.ok(unlocked.usable.includes("sampleSub"));
  assert.ok(!unlocked.restricted.includes("sampleSub"));

  // Follower emotes owned by a different channel are skipped.
  const otherChannel = await fetchTwitchEmoteCatalog(
    testHeaders,
    identity.broadcasterId,
    identity.botId,
    twitchEmoteFetch([], { following: false, includeOtherChannelFollower: true }),
    1234
  );
  assert.ok(!otherChannel.usable.includes("sampleHihi"));
  assert.ok(otherChannel.lockedFollower.includes("sampleHihi"));

  // Pagination fetches subsequent pages and terminates cleanly on duplicate cursor loops.
  const pageCalls = [];
  const paginated = await fetchTwitchEmoteCatalog(
    testHeaders,
    identity.broadcasterId,
    identity.botId,
    twitchEmoteFetch(pageCalls, { following: true, paginated: true, loopCursor: true }),
    1234
  );
  assert.deepEqual([...paginated.usable].sort(), ["LUL", "sampleLove"]);
  assert.equal(pageCalls.filter(u => u.includes("/helix/chat/emotes/user")).length, 2);

  // HTTP 401/403 throws EmoteScopeMissingError (no global-only fallback).
  for (const status of [401, 403]) {
    await assert.rejects(
      fetchTwitchEmoteCatalog(
        testHeaders,
        identity.broadcasterId,
        identity.botId,
        twitchEmoteFetch([], { userEmotesStatus: status }),
        1234
      ),
      EmoteScopeMissingError
    );
  }
});

test("reply filter spaces usable emotes, fixes case, strips unusable emotes and leaves mentions alone", () => {
  const policy = buildEmoteUsagePolicy(glossary, catalogFollowing);
  assert.equal(applyEmoteUsageToReply("so cute sampleLove!", policy), "so cute sampleLove !");
  assert.equal(applyEmoteUsageToReply("น่ารักsampleLoveมาก", policy), "น่ารัก sampleLove มาก");
  assert.equal(applyEmoteUsageToReply("hi SAMPLEHIHI", policy), "hi sampleHihi");
  assert.equal(applyEmoteUsageToReply("let's go sampleSub!", policy), "let's go!");
  assert.equal(applyEmoteUsageToReply("haha LUL sampleBits nice", policy), "haha LUL nice");
  assert.equal(applyEmoteUsageToReply("@sampleLove hello", policy), "@sampleLove hello");
  assert.equal(applyEmoteUsageToReply("plain text, nothing to do.", policy), "plain text, nothing to do.");
  assert.equal(applyEmoteUsageToReply("sampleSub", policy), "sampleSub", "never returns empty text");
  assert.equal(applyEmoteUsageToReply("so cute sampleSub!", null), "so cute sampleSub!", "off = unchanged");

  // When bot is not following, channel follower emotes are stripped too.
  const noFollowPolicy = buildEmoteUsagePolicy(glossary, catalogNotFollowing);
  assert.equal(applyEmoteUsageToReply("so cute sampleLove LUL", noFollowPolicy), "so cute LUL");
});

test("prompt block lists only usable emotes and is empty when none are usable", () => {
  const block = formatEmoteUsageInstructions(buildEmoteUsagePolicy(glossary, catalogFollowing));
  assert.ok(block.startsWith(EMOTE_USAGE_HEADING));
  assert.match(block, /- sampleLove: Hearts; affection\./);
  assert.match(block, /- LUL: Laughing\./);
  assert.doesNotMatch(block, /sampleSub|sampleGone/);
  assert.match(block, /case-sensitive/);
  assert.equal(formatEmoteUsageInstructions(buildEmoteUsagePolicy(glossary, null)), "");
  assert.equal(formatEmoteUsageInstructions(null), "");
});

test("supplementary emote context keeps the original wording when emote replies are off", () => {
  const matched = { sampleLove: "Hearts; affection." };
  assert.match(formatSupplementaryEmoteContext(matched), /do not output raw emote codes in your reply/);
  const on = formatSupplementaryEmoteContext(matched, { emoteRepliesEnabled: true });
  assert.doesNotMatch(on, /do not output raw emote codes/);
  assert.match(on, /TWITCH EMOTES YOU MAY USE IN YOUR REPLIES/);
});

test("policy resolution caches the v2 Twitch catalog in KV and memory, supports forceRefresh, and fails closed without global fallback", async () => {
  resetEmoteCatalogMemoryCache();
  const kv = memoryKv({ emotes: JSON.stringify(glossary) });
  const env = { ...identityEnv, TWITCH_CONFIG: kv };
  const calls = [];
  const now = 1_000_000;

  const policy = await resolveEmoteUsagePolicy(env, { request: twitchEmoteFetch(calls), headers: testHeaders, now, logger: quietLogger });
  assert.deepEqual(Object.keys(policy.allowed).sort(), ["LUL", "sampleHihi", "sampleLove"]);
  assert.equal(calls.length, 2);
  const expectedKey = emoteCatalogCacheKey(identity.broadcasterId, identity.botId);
  const cachePut = kv.puts.find(p => p.key === expectedKey);
  assert.ok(cachePut);
  assert.equal(cachePut.options.expirationTtl, 3600);

  // Memory cache hit: no further Twitch calls.
  await resolveEmoteUsagePolicy(env, { request: twitchEmoteFetch(calls), headers: testHeaders, now: now + 1000, logger: quietLogger });
  assert.equal(calls.length, 2);

  // KV cache hit after the memory cache is cleared.
  resetEmoteCatalogMemoryCache();
  await resolveEmoteUsagePolicy(env, { request: twitchEmoteFetch(calls), headers: testHeaders, now: now + 2000, logger: quietLogger });
  assert.equal(calls.length, 2);

  // forceRefresh queries Twitch again, but skips redundant KV write when catalog is unchanged.
  const putsBefore = kv.puts.length;
  await loadTwitchEmoteCatalog(env, { request: twitchEmoteFetch(calls), headers: testHeaders, now: now + 3000, forceRefresh: true });
  assert.equal(calls.length, 4);
  assert.equal(kv.puts.length, putsBefore);

  // Missing user:read:emotes in stored bot_oauth scope fails closed immediately with ZERO global fallback and zero Twitch calls.
  resetEmoteCatalogMemoryCache();
  const warnings = [];
  const scopeCalls = [];
  const noScopeEnv = {
    ...identityEnv,
    TWITCH_CLIENT_ID: "client-id",
    TWITCH_CONFIG: memoryKv({ emotes: JSON.stringify(glossary) }),
    MICHANBOT_TOKENS: memoryKv({
      bot_oauth: JSON.stringify({
        access_token: "bot-token",
        expires_at: now + 3600000,
        scope: ["user:read:chat", "user:write:chat", "user:bot"]
      })
    })
  };
  const noScopePolicy = await resolveEmoteUsagePolicy(noScopeEnv, {
    request: twitchEmoteFetch(scopeCalls),
    now,
    logger: { warn: msg => warnings.push(JSON.parse(msg)) }
  });
  assert.equal(scopeCalls.length, 0, "must fail fast without calling Twitch when recorded scope lacks user:read:emotes");
  assert.deepEqual(Object.keys(noScopePolicy.allowed), [], "must NOT fall back to global-only");
  assert.ok(noScopePolicy.blocked.has("LUL"));
  assert.ok(noScopePolicy.blocked.has("sampleLove"));
  assert.equal(warnings[0]?.event, "emote_usage_scope_missing");

  // Legacy token without recorded scope receiving HTTP 403 from Twitch also fails closed with ZERO global fallback.
  resetEmoteCatalogMemoryCache();
  const warnings403 = [];
  const deniedPolicy = await resolveEmoteUsagePolicy(
    { ...identityEnv, TWITCH_CONFIG: memoryKv({ emotes: JSON.stringify(glossary) }) },
    {
      request: twitchEmoteFetch([], { userEmotesStatus: 403 }),
      headers: testHeaders,
      now,
      logger: { warn: msg => warnings403.push(JSON.parse(msg)) }
    }
  );
  assert.deepEqual(Object.keys(deniedPolicy.allowed), []);
  assert.equal(warnings403[0]?.event, "emote_usage_scope_missing");

  // Twitch outage with no cache: no allowed emotes, glossary codes still blocked.
  resetEmoteCatalogMemoryCache();
  const failing = await resolveEmoteUsagePolicy(
    { ...identityEnv, TWITCH_CONFIG: memoryKv({ emotes: JSON.stringify(glossary) }) },
    { request: async () => new Response(null, { status: 503 }), headers: testHeaders, now, logger: quietLogger }
  );
  assert.deepEqual(Object.keys(failing.allowed), []);
  assert.ok(failing.blocked.has("sampleLove"));

  // Flag off: no policy at all, and no Twitch calls.
  resetEmoteCatalogMemoryCache();
  const offCalls = [];
  const off = await resolveEmoteUsagePolicy(
    { ...identityEnv, TWITCH_CONFIG: memoryKv({ emotes: JSON.stringify(glossary), [TWITCH_EMOTE_USAGE_KEY]: '{"enabled":false}' }) },
    { request: twitchEmoteFetch(offCalls), headers: testHeaders, now, logger: quietLogger }
  );
  assert.equal(off, null);
  assert.equal(offCalls.length, 0);
  assert.equal(
    await prepareOutgoingEmoteText(
      { ...identityEnv, TWITCH_CONFIG: memoryKv({ emotes: JSON.stringify(glossary), [TWITCH_EMOTE_USAGE_KEY]: '{"enabled":false}' }) },
      "so cute sampleSub!"
    ),
    "so cute sampleSub!"
  );
});

test("emote usage block is dropped rather than breaking chat when instructions are near the limit", () => {
  const block = formatEmoteUsageInstructions(buildEmoteUsagePolicy(glossary, catalogFollowing));
  const short = composeTwitchInstructionsWithEmoteUsage(identityEnv, "Be nice.", "live", block);
  assert.ok(short.includes(EMOTE_USAGE_HEADING));
  const nearLimit = "x".repeat(MAX_PLATFORM_INSTRUCTIONS_LENGTH - 400);
  const composed = composeTwitchInstructionsWithEmoteUsage(identityEnv, nearLimit, "live", block);
  assert.ok(!composed.includes(EMOTE_USAGE_HEADING));
  assert.ok(composed.length <= MAX_PLATFORM_INSTRUCTIONS_LENGTH);
});

test("chat instructions include the usable-emote block only when the loader returns one", async () => {
  const env = { ...identityEnv, TWITCH_CONFIG: memoryKv({ instructions: "Be nice." }) };
  const online = async () => ({ online: true, streamId: "1", startedAt: "2026-01-01T00:00:00Z" });
  const withBlock = await getTwitchChatInstructions(env, online, quietLogger, async () => `${EMOTE_USAGE_HEADING}\n- LUL: Laughing.`);
  assert.ok(withBlock.includes(EMOTE_USAGE_HEADING));
  const without = await getTwitchChatInstructions(env, online, quietLogger, async () => "");
  assert.ok(!without.includes(EMOTE_USAGE_HEADING));
});

function deliveryEnv(configKv, scopes = ["user:read:chat", "user:write:chat", "user:bot", BOT_EMOTES_SCOPE]) {
  return {
    ...identityEnv,
    TWITCH_CLIENT_ID: "client-id",
    TWITCH_CONFIG: configKv,
    MICHANBOT_TOKENS: {
      async get(key) {
        return key === "bot_oauth"
          ? { access_token: "cached-token", expires_at: Date.now() + 3600000, scope: scopes }
          : null;
      },
      async put() {}
    },
    TWITCH_REMINDERS_DB: {
      prepare() {
        return {
          bind() { return this; },
          async run() { return { meta: { changes: 1 } }; },
          async all() { return { results: [] }; }
        };
      }
    }
  };
}

test("deliverReply respects verified bot emotes (following, not following, and flag off)", async () => {
  const oldFetch = globalThis.fetch;
  const sent = [];
  let following = true;
  globalThis.fetch = async (url, init = {}) => {
    if (String(url) === "https://api.twitch.tv/helix/chat/messages") {
      sent.push(JSON.parse(init.body).message);
      return Response.json({ data: [{ is_sent: true, message_id: `sent-${sent.length}` }] });
    }
    return twitchEmoteFetch([], { following })(url, init);
  };
  const request = { platform: "twitch", channelId: identity.broadcasterId, messageId: "m1", username: "viewer_1", text: "yay sampleLove! sampleSub" };
  try {
    resetEmoteCatalogMemoryCache();
    await deliverReply(deliveryEnv(memoryKv({ emotes: JSON.stringify(glossary) })), request);

    // Bot NOT following: follower emote sampleLove is stripped too.
    following = false;
    resetEmoteCatalogMemoryCache();
    await deliverReply(deliveryEnv(memoryKv({ emotes: JSON.stringify(glossary) })), { ...request, messageId: "m2" });

    // Flag off: raw text passes through unchanged.
    resetEmoteCatalogMemoryCache();
    await deliverReply(
      deliveryEnv(memoryKv({ emotes: JSON.stringify(glossary), [TWITCH_EMOTE_USAGE_KEY]: '{"enabled":false}' })),
      { ...request, messageId: "m3" }
    );
  } finally {
    globalThis.fetch = oldFetch;
    resetEmoteCatalogMemoryCache();
  }
  assert.deepEqual(sent, [
    "@viewer_1 yay sampleLove !",
    "@viewer_1 yay!",
    "@viewer_1 yay sampleLove! sampleSub"
  ]);
});

const ADMIN_TOKEN = "super-secret-admin-passphrase-2026";
const ORIGIN = "https://my-bot-twitch.example.workers.dev";

async function adminCookie(env) {
  const url = new URL(`${ORIGIN}/admin/api/unlock`);
  const res = await handleAdminRequest(new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Requested-With": "michanbot-admin", Origin: ORIGIN },
    body: JSON.stringify({ token: ADMIN_TOKEN })
  }), url, env);
  return (res.headers.get("Set-Cookie") || "").split(";")[0];
}

function adminCall(env, cookie, path, method, payload, requestFn) {
  const url = new URL(`${ORIGIN}${path}`);
  const headers = { Cookie: cookie };
  if (method !== "GET") {
    Object.assign(headers, { "Content-Type": "application/json", "X-Requested-With": "michanbot-admin", Origin: ORIGIN });
  }
  return handleAdminRequest(
    new Request(url, { method, headers, body: payload === undefined ? undefined : JSON.stringify(payload) }),
    url,
    env,
    requestFn
  );
}

test("/admin reports user:read:emotes scope status, follow-locked emotes, verified usability, and toggles emote replies", async () => {
  const kv = memoryKv({ emotes: JSON.stringify(glossary) });
  const tokensKv = memoryKv({
    bot_oauth: JSON.stringify({
      access_token: "bot-token-never-leak",
      expires_at: Date.now() + 3600000,
      scope: ["user:read:chat", "user:write:chat", "user:bot"]
    })
  });
  const env = {
    ...identityEnv,
    ADMIN_TOKEN,
    TWITCH_CLIENT_ID: "client-id-123",
    TWITCH_CLIENT_SECRET: "client-secret-never-leak",
    TWITCH_EVENTSUB_SECRET: "eventsub-signing-secret-never-leak",
    TWITCH_CONFIG: kv,
    MICHANBOT_TOKENS: tokensKv
  };
  let following = false;
  const makeRequestFn = () => async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith("https://id.twitch.tv/oauth2/token")) return Response.json({ access_token: "app-token" });
    if (u.startsWith("https://api.twitch.tv/helix/users")) return Response.json({ data: [] });
    if (u.startsWith("https://api.twitch.tv/helix/eventsub/subscriptions")) return Response.json({ data: [] });
    return twitchEmoteFetch([], { following })(url, init);
  };
  const cookie = await adminCookie(env);

  // 1. Missing user:read:emotes: fails closed in /admin (no global fallback) and surfaces authorizePath.
  resetEmoteCatalogMemoryCache();
  const missingScope = await (await adminCall(env, cookie, "/admin/api/config", "GET", undefined, makeRequestFn())).json();
  assert.equal(missingScope.emotes.usage.enabled, true);
  assert.equal(missingScope.emotes.usage.botConnected, true);
  assert.equal(missingScope.emotes.usage.scopeGranted, false);
  assert.equal(missingScope.emotes.usage.catalogChecked, false);
  assert.deepEqual(missingScope.emotes.usage.usable, []);
  assert.equal(missingScope.emotes.usage.authorizePath, "/oauth/start?feature=emotes&return_to=%2Fadmin%23emotes");
  assert.deepEqual(
    missingScope.emotes.channelEmotes.map(e => e.code).sort(),
    ["sampleBits", "sampleHihi", "sampleLove", "sampleSub"]
  );

  // 2. Scope granted, bot NOT following: global LUL usable, channel follower emotes in lockedFollower & notUsable.
  tokensKv.store.set("bot_oauth", JSON.stringify({
    access_token: "bot-token-never-leak",
    expires_at: Date.now() + 3600000,
    scope: ["user:read:chat", "user:write:chat", "user:bot", BOT_EMOTES_SCOPE]
  }));
  resetEmoteCatalogMemoryCache();
  const notFollowingCfg = await (await adminCall(env, cookie, "/admin/api/config", "GET", undefined, makeRequestFn())).json();
  assert.equal(notFollowingCfg.emotes.usage.scopeGranted, true);
  assert.equal(notFollowingCfg.emotes.usage.catalogChecked, true);
  assert.deepEqual([...notFollowingCfg.emotes.usage.usable], ["LUL"]);
  assert.deepEqual([...notFollowingCfg.emotes.usage.lockedFollower].sort(), ["sampleHihi", "sampleLove"]);
  assert.deepEqual([...notFollowingCfg.emotes.usage.notUsable].sort(), ["sampleGone", "sampleHihi", "sampleLove", "sampleSub"]);
  assert.deepEqual([...notFollowingCfg.emotes.usage.catalogLockedFollower].sort(), ["sampleHihi", "sampleLove"]);

  // 3. Scope granted, bot following: follower + global emotes usable, lockedFollower empty.
  following = true;
  const cfg = await (await adminCall(env, cookie, "/admin/api/config", "GET", undefined, makeRequestFn())).json();
  assert.equal(cfg.emotes.usage.enabled, true);
  assert.equal(cfg.emotes.usage.scopeGranted, true);
  assert.equal(cfg.emotes.usage.catalogChecked, true);
  assert.deepEqual([...cfg.emotes.usage.usable].sort(), ["LUL", "sampleHihi", "sampleLove"]);
  assert.deepEqual([...cfg.emotes.usage.notUsable].sort(), ["sampleGone", "sampleSub"]);
  assert.deepEqual(cfg.emotes.usage.lockedFollower, []);
  assert.deepEqual([...cfg.emotes.usage.catalogUsable].sort(), ["Kappa", "LUL", "sampleHihi", "sampleLove"]);

  const bad = await adminCall(env, cookie, "/admin/api/emote-usage", "PUT", { enabled: "no" });
  assert.equal(bad.status, 400);

  const off = await adminCall(env, cookie, "/admin/api/emote-usage", "PUT", { enabled: false });
  assert.equal(off.status, 200);
  assert.deepEqual(JSON.parse(kv.store.get(TWITCH_EMOTE_USAGE_KEY)), { enabled: false });
  assert.equal(await isEmoteUsageEnabled(env), false);

  const cfgOff = await (await adminCall(env, cookie, "/admin/api/config", "GET", undefined, makeRequestFn())).json();
  assert.equal(cfgOff.emotes.usage.enabled, false);
  assert.equal(cfgOff.features.find(f => f.id === "emotes").enabled, false);

  await adminCall(env, cookie, "/admin/api/emote-usage", "PUT", { enabled: true });
  assert.equal(await isEmoteUsageEnabled(env), true);

  // The switch requires an authenticated, CSRF-checked request.
  const url = new URL(`${ORIGIN}/admin/api/emote-usage`);
  const anon = await handleAdminRequest(new Request(url, { method: "PUT", body: "{}" }), url, env);
  assert.equal(anon.status, 401);

  const page = await (await adminCall(env, cookie, "/admin", "GET")).text();
  assert.match(page, /data-tab="emotes"/);
  assert.match(page, /data-tab="developer"/);
  const emotesPanel = page.match(/<section id="panel-emotes"[\s\S]*?<\/section>/)?.[0] || "";
  assert.match(emotesPanel, /id="emotes-master-switch"/, "Emotes switch lives in the Emotes tab");
  assert.match(emotesPanel, /id="emote-usage-scope-box"/);
  assert.match(emotesPanel, /id="emote-usage-auth-link"/);
  assert.match(emotesPanel, /id="emote-usage-copy-btn"/);
  assert.match(emotesPanel, /id="emote-usage-follow-hint"/);
  const developerPanel = page.match(/<section id="panel-developer"[\s\S]*?<\/section>/)?.[0] || "";
  assert.match(developerPanel, /There are currently no experimental features available\./);
  assert.doesNotMatch(developerPanel, /emote-usage-switch/);
  const corePanel = page.match(/<section id="panel-core"[\s\S]*?<\/section>/)?.[0] || "";
  assert.doesNotMatch(corePanel, /emotes-master-switch|emotes-list/);
  const script = page.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.doesNotThrow(() => new Function(script), "dashboard script must be valid JS");

  // Usable emotes first (A→Z, case-insensitive), then not usable (A→Z).
  const sortSource = script.match(/function sortEmoteDraft\(list\) \{[\s\S]*?\n    \}\n/)?.[0];
  assert.ok(sortSource);
  const sortEmoteDraft = new Function("state", `${sortSource}; return sortEmoteDraft;`)({
    emoteUsage: { usable: ["sampleLove", "LUL", "sampleHihi"] }
  });
  const sorted = sortEmoteDraft(
    ["sampleSub", "sampleLove", "sampleGone", "LUL", "sampleHihi", "aaaUnknown"].map(code => ({ code, meaning: "x" }))
  ).map(item => item.code);
  assert.deepEqual(sorted, ["LUL", "sampleHihi", "sampleLove", "aaaUnknown", "sampleGone", "sampleSub"]);

  // Tier grouping separates Follower -> Tier 1 -> Tier 2 -> Tier 3 -> Bits -> Custom / Other,
  // omits empty groups, and preserves usable-first A→Z order within each group.
  const groupBlock = script.match(
    /const EMOTE_GROUPS = \[[\s\S]*?function buildEmoteDraft\(savedEntries, channelEmotes\) \{[\s\S]*?\n    \}\n/
  )?.[0];
  assert.ok(groupBlock, "expected emote grouping helpers in admin script");
  const makeGrouping = new Function(
    "state",
    `${groupBlock}\n${sortSource}\nreturn { buildEmoteDraft, groupEmoteDraft };`
  );
  const { buildEmoteDraft, groupEmoteDraft } = makeGrouping({
    emoteUsage: { catalogUsable: ["folB", "sub1Usable", "LUL"] }
  });

  const draft = buildEmoteDraft(
    { LUL: "laughing", folA: "hello" },
    [
      { code: "bitsOne", emoteType: "bitstier", tier: "" },
      { code: "sub3One", emoteType: "subscriptions", tier: "3000" },
      { code: "sub1Locked", emoteType: "subscriptions", tier: "1000" },
      { code: "sub1Usable", emoteType: "subscriptions", tier: "1000" },
      { code: "folA", emoteType: "follower", tier: "" },
      { code: "folB", emoteType: "follower", tier: "" },
      { code: "unknownCh", emoteType: "", tier: "" }
    ]
  );
  const grouped = groupEmoteDraft(draft);
  assert.deepEqual(
    grouped.map(g => ({
      key: g.key,
      label: g.label,
      codes: g.entries.map(e => e.item.code)
    })),
    [
      { key: "follower", label: "Follower", codes: ["folB", "folA"] },
      { key: "tier1", label: "Tier 1 Sub", codes: ["sub1Usable", "sub1Locked"] },
      { key: "tier3", label: "Tier 3 Sub", codes: ["sub3One"] },
      { key: "bits", label: "Bits", codes: ["bitsOne"] },
      { key: "custom", label: "Custom / Other", codes: ["LUL", "unknownCh"] }
    ]
  );
  // Tier 2 Sub and Subscriber were omitted because they had zero emotes.
  assert.equal(grouped.some(g => g.key === "tier2" || g.key === "subscriber"), false);

  // Unknown subscriber tier falls back to Subscriber section, and Tier 2 Sub appears in order.
  const subFallback = groupEmoteDraft([
    { code: "subNoTier", isChannel: true, emoteType: "subscriptions", tier: "" },
    { code: "sub2One", isChannel: true, emoteType: "subscriptions", tier: "2000" }
  ]);
  assert.deepEqual(
    subFallback.map(g => [g.key, g.label, g.entries.map(e => e.item.code)]),
    [
      ["tier2", "Tier 2 Sub", ["sub2One"]],
      ["subscriber", "Subscriber", ["subNoTier"]]
    ]
  );

  // Summary and pill wording clearly distinguish understood emotes vs bot-sendable emotes.
  assert.match(script, /filledCount \+ " \/ " \+ totalCount \+ " meanings"/);
  assert.match(script, /Understands " \+ understoodCount \+ " emote/);
  assert.match(script, /Can send " \+ usableCount \+ " in replies/);
  assert.doesNotMatch(script, /Verified with Twitch: the bot can send|Bot can use|Bot can't use/);

  // Tier-aware two-badge labels: uniform channel tiers show two header badges
  // (status + Can send / Can't send), while mixed groups and Custom / Other use per-row badges.
  const accessBlock = script.match(
    /function getEmoteUsageState\(code\) \{[\s\S]*?function resolveGroupAccessBadges\(group\) \{[\s\S]*?\n    \}\n/
  )?.[0];
  assert.ok(accessBlock, "expected two-badge access helpers in admin script");
  const makeAccess = new Function(
    "state",
    `${accessBlock}\nreturn { getEmoteUsageState, describeEmoteAccessBadges, resolveGroupAccessBadges };`
  );
  const access = makeAccess({
    emoteUsage: {
      checked: true,
      usable: ["folA", "sub1Ok", "LUL", "bitsUnlocked"],
      notUsable: ["sub1A", "sub2A", "sub3A", "bitsLocked", "catJam"],
      lockedFollower: ["folLocked"],
      catalogUsable: ["folA", "sub1Ok", "LUL", "bitsUnlocked"],
      catalogRestricted: ["sub1A", "sub2A", "sub3A", "bitsLocked"],
      catalogLockedFollower: ["folLocked"]
    }
  });

  const badgeTexts = (badges) => (badges ? badges.map(b => b.text) : null);

  // Uniform Follower group (following vs not following)
  assert.deepEqual(
    badgeTexts(access.resolveGroupAccessBadges({ key: "follower", entries: [{ item: { code: "folA" } }] })),
    ["Following", "Can send"]
  );
  assert.deepEqual(
    badgeTexts(access.resolveGroupAccessBadges({ key: "follower", entries: [{ item: { code: "folLocked" } }] })),
    ["Not following", "Can't send"]
  );
  // Uniform Tier 1/2/3 Sub groups
  assert.deepEqual(
    badgeTexts(access.resolveGroupAccessBadges({ key: "tier1", entries: [{ item: { code: "sub1Ok" } }] })),
    ["Subscribed", "Can send"]
  );
  assert.deepEqual(
    badgeTexts(access.resolveGroupAccessBadges({ key: "tier1", entries: [{ item: { code: "sub1A" } }] })),
    ["Not Tier 1 Sub", "Can't send"]
  );
  assert.deepEqual(
    badgeTexts(access.resolveGroupAccessBadges({ key: "tier2", entries: [{ item: { code: "sub2A" } }] })),
    ["Not Tier 2 Sub", "Can't send"]
  );
  assert.deepEqual(
    badgeTexts(access.resolveGroupAccessBadges({ key: "tier3", entries: [{ item: { code: "sub3A" } }] })),
    ["Not Tier 3 Sub", "Can't send"]
  );
  // Mixed Bits group returns null header badges so each row gets its own 2 badges
  assert.equal(
    access.resolveGroupAccessBadges({
      key: "bits",
      entries: [{ item: { code: "bitsUnlocked" } }, { item: { code: "bitsLocked" } }]
    }),
    null
  );
  assert.deepEqual(badgeTexts(access.describeEmoteAccessBadges("bits", "usable")), ["Bits unlocked", "Can send"]);
  assert.deepEqual(badgeTexts(access.describeEmoteAccessBadges("bits", "restricted")), ["Bits locked", "Can't send"]);
  // Custom / Other always uses per-row send badges
  assert.equal(
    access.resolveGroupAccessBadges({ key: "custom", entries: [{ item: { code: "LUL" } }] }),
    null
  );
  assert.deepEqual(badgeTexts(access.describeEmoteAccessBadges("custom", "usable")), ["Can send"]);
  assert.deepEqual(badgeTexts(access.describeEmoteAccessBadges("custom", "restricted")), ["Can't send"]);
});
