import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { identity, identityEnv } from "./support/twitch-identity.js";
import {
  TWITCH_REDEMPTIONS_KEY,
  loadTwitchChannelRewards,
  loadTwitchRedemptions,
  matchRedemptionRule,
  selectRedemptionPrompt
} from "../src/redemptions.ts";
import { createRedemptionsModule } from "../src/modules/redemptions.ts";
import { describeTwitchModuleConfiguration } from "../src/modules/status.ts";
import { twitchRedemptionToMessage, handleTwitchWebhook } from "../src/eventsub.ts";
import {
  BROADCASTER_REDEMPTIONS_TOKEN_KEY,
  BroadcasterRedemptionsTokenError,
  getBroadcasterRedemptionsAccessToken,
  startBroadcasterOAuth,
  finishOAuth
} from "../src/oauth.ts";

function signedWebhookRequest(payload, secret = "example-secret") {
  const raw = JSON.stringify(payload);
  const id = `evt-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const timestamp = new Date().toISOString();
  const signature = "sha256=" + createHmac("sha256", secret)
    .update(id + timestamp + raw)
    .digest("hex");
  return new Request("https://example.test/twitch", {
    method: "POST",
    headers: {
      "Twitch-Eventsub-Message-Id": id,
      "Twitch-Eventsub-Message-Timestamp": timestamp,
      "Twitch-Eventsub-Message-Signature": signature,
      "Twitch-Eventsub-Message-Type": "notification"
    },
    body: raw
  });
}

function makeD1Stub() {
  const seen = new Set();
  const writes = [];
  return {
    seen,
    writes,
    db: {
      prepare(sql) {
        let bound = [];
        return {
          bind(...args) { bound = args; return this; },
          async run() {
            if (sql.includes("INSERT")) {
              seen.add(bound[0]);
              writes.push(bound);
            }
            return { meta: { changes: 1 } };
          },
          async all() {
            const matched = bound.slice(0, 2).find(key => seen.has(key));
            return { results: matched ? [{ dedup_key: matched }] : [] };
          }
        };
      }
    }
  };
}

test("loadTwitchRedemptions parses shorthand and object rules and rejects malformed config", async () => {
  assert.deepEqual(
    await loadTwitchRedemptions({ TWITCH_CONFIG: { async get() { return null; } } }),
    {}
  );

  const rules = await loadTwitchRedemptions({
    TWITCH_CONFIG: {
      async get(key) {
        assert.equal(key, TWITCH_REDEMPTIONS_KEY);
        return JSON.stringify({
          hihi: "Greet the viewer warmly!",
          "reward-uuid-1": {
            prompt: "Give a playful Japanese greeting!",
            language: "Japanese",
            enabled: true
          },
          muted: {
            prompt: "Should not fire",
            enabled: false
          }
        });
      }
    }
  });

  assert.deepEqual(rules.hihi, { prompt: "Greet the viewer warmly!", language: "auto", enabled: true });
  assert.deepEqual(rules["reward-uuid-1"], { prompt: "Give a playful Japanese greeting!", language: "Japanese", enabled: true });
  assert.equal(rules.muted.enabled, false);

  await assert.rejects(
    loadTwitchRedemptions({ TWITCH_CONFIG: { async get() { return "{invalid"; } } }),
    /invalid JSON/
  );
  await assert.rejects(
    loadTwitchRedemptions({
      TWITCH_CONFIG: { async get() { return JSON.stringify({ hihi: { prompt: "ok", language: "French" } }); } }
    }),
    /invalid language/
  );
});

test("matchRedemptionRule prioritizes exact reward ID over title and ignores disabled or unmatched rewards", () => {
  const rules = {
    hihi: { prompt: "By title", language: "auto", enabled: true },
    "reward-uuid-1": { prompt: "By ID", language: "Thai", enabled: true },
    paused: { prompt: "Paused", language: "auto", enabled: false }
  };

  // Case-insensitive title match.
  assert.equal(matchRedemptionRule(rules, { id: "other-id", title: "  HiHi  " })?.prompt, "By title");
  // Exact reward ID wins even if title also matches another rule.
  assert.equal(matchRedemptionRule(rules, { id: "reward-uuid-1", title: "hihi" })?.prompt, "By ID");
  // Disabled or unknown reward returns null.
  assert.equal(matchRedemptionRule(rules, { id: "x", title: "paused" }), null);
  assert.equal(matchRedemptionRule(rules, { id: "x", title: "hydrate" }), null);
});

test("twitchRedemptionToMessage normalizes 1-click and text-input redemptions and rejects invalid events", () => {
  const oneClick = twitchRedemptionToMessage({
    id: "red-1",
    broadcaster_user_id: identity.broadcasterId,
    user_id: "555",
    user_login: "thai_fan",
    user_input: "",
    reward: { id: "rw-hihi", title: "hihi" }
  }, { prompt: "Say hi!", language: "auto" }, identity);

  assert.equal(oneClick.messageId, "redemption:red-1");
  assert.equal(oneClick.text, "[Channel Points Redemption: hihi]");
  assert.equal(oneClick.languageText, "");
  assert.equal(oneClick.replyLanguage, null);
  assert.deepEqual(oneClick.redemption, {
    redemptionId: "red-1",
    rewardId: "rw-hihi",
    rewardTitle: "hihi",
    prompt: "Say hi!",
    userInput: null
  });

  const withInput = twitchRedemptionToMessage({
    id: "red-2",
    broadcaster_user_id: identity.broadcasterId,
    user_id: "555",
    user_login: "jp_fan",
    user_input: "  こんにちは！  ",
    reward: { id: "rw-ask", title: "Ask Bot" }
  }, { prompt: "Answer kindly!", language: "Japanese" }, identity);

  assert.equal(withInput.text, "こんにちは！");
  assert.equal(withInput.languageText, "こんにちは！");
  assert.equal(withInput.replyLanguage, "Japanese");
  assert.equal(withInput.redemption.userInput, "こんにちは！");

  // Rejects bot self-redemptions and wrong broadcaster IDs.
  assert.equal(twitchRedemptionToMessage({
    id: "red-bot",
    broadcaster_user_id: identity.broadcasterId,
    user_id: identity.botId,
    user_login: identity.botLogin,
    reward: { id: "rw-hihi", title: "hihi" }
  }, { prompt: "Say hi!", language: "auto" }, identity), null);

  assert.equal(twitchRedemptionToMessage({
    id: "red-other",
    broadcaster_user_id: "999999",
    user_id: "555",
    user_login: "viewer",
    reward: { id: "rw-hihi", title: "hihi" }
  }, { prompt: "Say hi!", language: "auto" }, identity), null);
});

test("handleTwitchWebhook enqueues matching redemption once, skips unmatched rewards, and survives bad KV config with 200 OK", async () => {
  const queued = [];
  const { db } = makeD1Stub();
  const env = {
    ...identityEnv,
    TWITCH_EVENTSUB_SECRET: "example-secret",
    TWITCH_CONFIG: {
      async get(key) {
        if (key === "redemptions") {
          return JSON.stringify({
            hihi: { prompt: "Greet cheerfully!", language: "auto" }
          });
        }
        return null;
      }
    },
    TWITCH_REMINDERS_DB: db,
    MICHANBOT_QUEUE: { async send(job) { queued.push(job); } }
  };

  const payload = {
    subscription: {
      type: "channel.channel_points_custom_reward_redemption.add",
      condition: { broadcaster_user_id: identity.broadcasterId }
    },
    event: {
      id: "redemption-uuid-1",
      broadcaster_user_id: identity.broadcasterId,
      user_id: "777",
      user_login: "viewer_777",
      user_input: "",
      reward: { id: "rw-1", title: "HiHi" }
    }
  };

  // First webhook enqueues.
  const first = await handleTwitchWebhook(signedWebhookRequest(payload), env);
  assert.equal(first.status, 200);
  assert.equal(queued.length, 1);
  assert.equal(queued[0].version, 1);
  assert.equal(queued[0].message.messageId, "redemption:redemption-uuid-1");
  assert.equal(queued[0].message.redemption.prompt, "Greet cheerfully!");

  // Duplicate Twitch webhook delivery for same redemption ID is skipped by D1 dedup.
  const duplicate = await handleTwitchWebhook(signedWebhookRequest(payload), env);
  assert.equal(duplicate.status, 200);
  assert.equal(queued.length, 1);

  // Unmatched reward is acknowledged with 200 OK without queueing.
  const unmatched = await handleTwitchWebhook(signedWebhookRequest({
    ...payload,
    event: { ...payload.event, id: "redemption-uuid-2", reward: { id: "rw-2", title: "Hydrate" } }
  }), env);
  assert.equal(unmatched.status, 200);
  assert.equal(queued.length, 1);

  // Malformed KV JSON logs error and returns 200 OK so Twitch won't revoke the webhook.
  const badKvEnv = {
    ...env,
    TWITCH_CONFIG: { async get() { return "{broken-json"; } }
  };
  const badKvResponse = await handleTwitchWebhook(signedWebhookRequest({
    ...payload,
    event: { ...payload.event, id: "redemption-uuid-3" }
  }), badKvEnv);
  assert.equal(badKvResponse.status, 200);
  assert.equal(queued.length, 1);
});

test("MODULE_REDEMPTIONS can be disabled and is reflected in module configuration status", async () => {
  assert.equal(createRedemptionsModule({ MODULE_REDEMPTIONS: "disabled" }), null);
  assert.throws(() => createRedemptionsModule({ MODULE_REDEMPTIONS: "typo" }), /redemptions/);

  const statusWithoutFlag = describeTwitchModuleConfiguration({
    MODULE_DELIVERY: "twitch-api",
    MODULE_REMINDERS: "native"
  });
  assert.equal("redemptions" in statusWithoutFlag.modules, false);
  assert.equal(statusWithoutFlag.configurationValid, true);

  const statusWithFlag = describeTwitchModuleConfiguration({
    MODULE_DELIVERY: "twitch-api",
    MODULE_REMINDERS: "native",
    MODULE_REDEMPTIONS: "kv"
  });
  assert.deepEqual(statusWithFlag.modules.redemptions, { configured: "kv", valid: true });
  assert.equal(statusWithFlag.configurationValid, true);
});

test("broadcaster OAuth stores read-only token when channel:read:redemptions is granted, keeps channel:bot-only tokenless, and rejects wrong accounts", async () => {
  const stored = new Map();
  const originalFetch = globalThis.fetch;

  const env = {
    ...identityEnv,
    TWITCH_CLIENT_ID: "client-id",
    TWITCH_CLIENT_SECRET: "client-secret",
    TWITCH_REDIRECT_URI: "https://example.test/oauth/callback",
    MICHANBOT_TOKENS: {
      async put(key, value) { stored.set(key, value); },
      async get(key, type) {
        const val = stored.get(key) ?? null;
        if (val === null) return null;
        return type === "json" ? JSON.parse(val) : val;
      },
      async delete(key) { stored.delete(key); }
    }
  };

  const redirect = await startBroadcasterOAuth(env);
  assert.equal(redirect.status, 302);
  const location = new URL(redirect.headers.get("Location"));
  assert.equal(location.searchParams.get("scope"), "channel:bot channel:read:redemptions");
  assert.equal(location.searchParams.get("redirect_uri"), env.TWITCH_REDIRECT_URI);
  assert.equal(location.searchParams.get("force_verify"), "true");
  const state = location.searchParams.get("state");
  assert.equal(stored.get(`oauth_state:${state}`), "broadcaster");

  try {
    // Valid broadcaster granting channel:read:redemptions persists read-only token in KV.
    globalThis.fetch = async url => {
      if (String(url).endsWith("/token")) {
        return Response.json({
          access_token: "broadcaster-redemptions-token",
          refresh_token: "broadcaster-refresh",
          expires_in: 3600,
          scope: ["channel:bot", "channel:read:redemptions"]
        });
      }
      if (String(url).endsWith("/validate")) {
        return Response.json({
          user_id: identity.broadcasterId,
          login: identity.broadcasterLogin,
          scopes: ["channel:bot", "channel:read:redemptions"]
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    };

    const okRes = await finishOAuth(
      new URL(`https://example.test/oauth/callback?code=abc&state=${state}`),
      env
    );
    assert.equal(okRes.status, 200);
    const okText = await okRes.text();
    assert.match(okText, /channel:bot and channel:read:redemptions/);
    assert.match(okText, /Read-only Channel Points token stored/);
    assert.equal(stored.has(`oauth_state:${state}`), false, "state key deleted");
    const savedToken = JSON.parse(stored.get(BROADCASTER_REDEMPTIONS_TOKEN_KEY));
    assert.equal(savedToken.access_token, "broadcaster-redemptions-token");
    assert.equal(savedToken.refresh_token, "broadcaster-refresh");
    assert.equal(savedToken.user_id, identity.broadcasterId);
    assert.deepEqual(savedToken.scope, ["channel:bot", "channel:read:redemptions"]);
    assert.ok(savedToken.expires_at > Date.now());

    // Core-only broadcaster OAuth (channel:bot) discards its token and leaves existing redemptions token intact.
    const coreRedirect = await startBroadcasterOAuth(
      env,
      new URL("https://example.test/oauth/broadcaster/start?feature=core")
    );
    const coreState = new URL(coreRedirect.headers.get("Location")).searchParams.get("state");
    globalThis.fetch = async url => {
      if (String(url).endsWith("/token")) {
        return Response.json({
          access_token: "core-only-temp-token",
          refresh_token: "core-only-refresh",
          expires_in: 3600,
          scope: ["channel:bot"]
        });
      }
      if (String(url).endsWith("/validate")) {
        return Response.json({
          user_id: identity.broadcasterId,
          login: identity.broadcasterLogin,
          scopes: ["channel:bot"]
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    };
    const coreRes = await finishOAuth(
      new URL(`https://example.test/oauth/callback?code=core&state=${coreState}`),
      env
    );
    assert.equal(coreRes.status, 200);
    assert.match(await coreRes.text(), /No broadcaster token was stored/);
    assert.equal(
      JSON.parse(stored.get(BROADCASTER_REDEMPTIONS_TOKEN_KEY)).access_token,
      "broadcaster-redemptions-token",
      "core-only OAuth must not overwrite existing redemptions token"
    );

    // Wrong account (e.g. bot account) is rejected with 403 and does not touch stored tokens.
    stored.clear();
    const secondRedirect = await startBroadcasterOAuth(env);
    const secondState = new URL(secondRedirect.headers.get("Location")).searchParams.get("state");
    globalThis.fetch = async url => {
      if (String(url).endsWith("/token")) {
        return Response.json({ access_token: "wrong-token", expires_in: 3600, scope: [] });
      }
      return Response.json({ user_id: identity.botId, login: identity.botLogin });
    };

    const wrongRes = await finishOAuth(
      new URL(`https://example.test/oauth/callback?code=def&state=${secondState}`),
      env
    );
    assert.equal(wrongRes.status, 403);
    assert.equal(stored.size, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("getBroadcasterRedemptionsAccessToken caches valid tokens, refreshes expired ones, and fails closed on mismatch or missing scope", async () => {
  const store = new Map();
  const makeEnv = () => ({
    ...identityEnv,
    TWITCH_CLIENT_ID: "client-id",
    TWITCH_CLIENT_SECRET: "client-secret",
    MICHANBOT_TOKENS: {
      async get(key, type) {
        const val = store.get(key) ?? null;
        if (val === null) return null;
        return type === "json" ? JSON.parse(val) : val;
      },
      async put(key, value) { store.set(key, value); },
      async delete(key) { store.delete(key); }
    }
  });

  // Missing token -> missing_token.
  await assert.rejects(
    getBroadcasterRedemptionsAccessToken(makeEnv(), { expectedBroadcasterId: identity.broadcasterId }),
    err => err instanceof BroadcasterRedemptionsTokenError && err.reason === "missing_token"
  );

  // Valid unexpired token returns immediately without network calls.
  store.set(BROADCASTER_REDEMPTIONS_TOKEN_KEY, JSON.stringify({
    access_token: "fresh-token",
    refresh_token: "ref-1",
    expires_at: Date.now() + 3600_000,
    scope: ["channel:read:redemptions"],
    user_id: identity.broadcasterId
  }));
  const cached = await getBroadcasterRedemptionsAccessToken(makeEnv(), {
    expectedBroadcasterId: identity.broadcasterId,
    request: async () => { throw new Error("must not call network for fresh token"); }
  });
  assert.equal(cached, "fresh-token");

  // Account mismatch fails closed without network calls.
  await assert.rejects(
    getBroadcasterRedemptionsAccessToken(makeEnv(), {
      expectedBroadcasterId: "999999999",
      request: async () => { throw new Error("must not call network on mismatch"); }
    }),
    err => err instanceof BroadcasterRedemptionsTokenError && err.reason === "account_mismatch"
  );

  // Missing scope fails closed.
  store.set(BROADCASTER_REDEMPTIONS_TOKEN_KEY, JSON.stringify({
    access_token: "bot-only-token",
    scope: ["channel:bot"],
    user_id: identity.broadcasterId
  }));
  await assert.rejects(
    getBroadcasterRedemptionsAccessToken(makeEnv(), { expectedBroadcasterId: identity.broadcasterId }),
    err => err instanceof BroadcasterRedemptionsTokenError && err.reason === "missing_scope"
  );

  // Expired token refreshes via Twitch and writes updated record back to KV.
  store.set(BROADCASTER_REDEMPTIONS_TOKEN_KEY, JSON.stringify({
    access_token: "expired-token",
    refresh_token: "ref-old",
    expires_at: Date.now() - 1000,
    scope: ["channel:read:redemptions"],
    user_id: identity.broadcasterId
  }));
  const refreshed = await getBroadcasterRedemptionsAccessToken(makeEnv(), {
    expectedBroadcasterId: identity.broadcasterId,
    request: async (url, init) => {
      assert.equal(String(url), "https://id.twitch.tv/oauth2/token");
      assert.equal(init.method, "POST");
      assert.equal(init.body.get("grant_type"), "refresh_token");
      assert.equal(init.body.get("refresh_token"), "ref-old");
      return Response.json({
        access_token: "new-broadcaster-token",
        refresh_token: "ref-new",
        expires_in: 7200,
        scope: ["channel:read:redemptions"]
      });
    }
  });
  assert.equal(refreshed, "new-broadcaster-token");
  const persisted = JSON.parse(store.get(BROADCASTER_REDEMPTIONS_TOKEN_KEY));
  assert.equal(persisted.access_token, "new-broadcaster-token");
  assert.equal(persisted.refresh_token, "ref-new");
  assert.equal(persisted.user_id, identity.broadcasterId);
});

test("loadTwitchChannelRewards fetches and sanitizes rewards, retries once on 401, and classifies affiliate/auth/network errors", async () => {
  const store = new Map();
  const makeEnv = (overrides = {}) => ({
    ...identityEnv,
    TWITCH_CLIENT_ID: "client-id",
    TWITCH_CLIENT_SECRET: "client-secret",
    MICHANBOT_TOKENS: {
      async get(key, type) {
        const val = store.get(key) ?? null;
        if (val === null) return null;
        return type === "json" ? JSON.parse(val) : val;
      },
      async put(key, value) { store.set(key, value); },
      async delete(key) { store.delete(key); }
    },
    ...overrides
  });

  // 1. Unconfigured identity returns unconfigured without network calls.
  const unconfigured = await loadTwitchChannelRewards(makeEnv({ TWITCH_BROADCASTER_ID: "" }), {
    request: async () => { throw new Error("unexpected network call"); }
  });
  assert.equal(unconfigured.status, "unconfigured");

  // 2. Missing broadcaster token returns needs_auth without network calls.
  const needsAuth = await loadTwitchChannelRewards(makeEnv(), {
    request: async () => { throw new Error("unexpected network call"); }
  });
  assert.equal(needsAuth.status, "needs_auth");
  assert.equal(needsAuth.tokenStored, false);

  // 3. Valid token fetches custom rewards, sanitizes URLs & hex colors, and deduplicates IDs.
  store.set(BROADCASTER_REDEMPTIONS_TOKEN_KEY, JSON.stringify({
    access_token: "bc-token-1",
    refresh_token: "bc-ref-1",
    expires_at: Date.now() + 3600_000,
    scope: ["channel:read:redemptions"],
    user_id: identity.broadcasterId
  }));
  const okResult = await loadTwitchChannelRewards(makeEnv(), {
    request: async (url, init) => {
      assert.equal(
        String(url),
        `https://api.twitch.tv/helix/channel_points/custom_rewards?broadcaster_id=${identity.broadcasterId}`
      );
      assert.equal(init.headers.Authorization, "Bearer bc-token-1");
      assert.equal(init.headers["Client-Id"], "client-id");
      return Response.json({
        data: [
          {
            id: "rw-1",
            title: "Hydrate!",
            cost: 250,
            prompt: "Remind the streamer to drink water",
            background_color: "#9147FF",
            is_enabled: true,
            is_paused: false,
            is_user_input_required: false,
            image: { url_2x: "https://static-cdn.jtvnw.net/custom-reward-images/rw-1-2.png" },
            default_image: { url_2x: "https://static-cdn.jtvnw.net/custom-reward-images/default-2.png" }
          },
          {
            id: "rw-2",
            title: "Ask Bot",
            cost: 500,
            prompt: "",
            background_color: "javascript:alert(1)",
            is_enabled: false,
            is_paused: true,
            is_user_input_required: true,
            image: { url_2x: "https://evil.example/tracker.png" },
            default_image: { url_1x: "https://static-cdn.jtvnw.net/custom-reward-images/default-1.png" }
          },
          { id: "rw-1", title: "Duplicate ignored", cost: 999 }
        ]
      });
    }
  });
  assert.equal(okResult.status, "ok");
  assert.equal(okResult.checked, true);
  assert.equal(okResult.tokenStored, true);
  assert.equal(okResult.rewards.length, 2);
  assert.deepEqual(okResult.rewards[0], {
    id: "rw-1",
    title: "Hydrate!",
    cost: 250,
    twitchPrompt: "Remind the streamer to drink water",
    imageUrl: "https://static-cdn.jtvnw.net/custom-reward-images/rw-1-2.png",
    backgroundColor: "#9147FF",
    isEnabled: true,
    isPaused: false,
    isUserInputRequired: false
  });
  assert.deepEqual(okResult.rewards[1], {
    id: "rw-2",
    title: "Ask Bot",
    cost: 500,
    twitchPrompt: "",
    imageUrl: "https://static-cdn.jtvnw.net/custom-reward-images/default-1.png",
    backgroundColor: null,
    isEnabled: false,
    isPaused: true,
    isUserInputRequired: true
  });

  // 4. HTTP 401 triggers a single forced refresh and succeeds on retry.
  let rewardCalls = 0;
  const retried = await loadTwitchChannelRewards(makeEnv(), {
    request: async (url, init) => {
      if (String(url).startsWith("https://id.twitch.tv/oauth2/token")) {
        return Response.json({
          access_token: "bc-token-refreshed",
          refresh_token: "bc-ref-2",
          expires_in: 3600,
          scope: ["channel:read:redemptions"]
        });
      }
      rewardCalls += 1;
      if (rewardCalls === 1) {
        assert.equal(init.headers.Authorization, "Bearer bc-token-1");
        return Response.json({ status: 401, message: "Invalid OAuth token" }, { status: 401 });
      }
      assert.equal(init.headers.Authorization, "Bearer bc-token-refreshed");
      return Response.json({ data: [{ id: "rw-ok", title: "Hihi", cost: 100, is_enabled: true }] });
    }
  });
  assert.equal(retried.status, "ok");
  assert.equal(rewardCalls, 2);
  assert.equal(retried.rewards[0].title, "Hihi");

  // 5. HTTP 403 for non-Affiliate/Partner returns status "not_affiliate".
  const notAffiliate = await loadTwitchChannelRewards(makeEnv(), {
    request: async () => Response.json(
      { error: "Forbidden", status: 403, message: "The broadcaster is not a partner or affiliate." },
      { status: 403 }
    )
  });
  assert.equal(notAffiliate.status, "not_affiliate");
  assert.equal(notAffiliate.checked, true);

  // 6. HTTP 500 returns status "error" without throwing.
  const serverErr = await loadTwitchChannelRewards(makeEnv(), {
    request: async () => new Response("Internal Server Error", { status: 500 })
  });
  assert.equal(serverErr.status, "error");
  assert.equal(serverErr.rewards.length, 0);
});

test("loadTwitchRedemptions parses weighted prompts arrays and validates weights and conflicts", async () => {
  const rules = await loadTwitchRedemptions({
    TWITCH_CONFIG: {
      async get() {
        return JSON.stringify({
          "ฮายๆ / Hihi": {
            language: "auto",
            prompts: [
              { weight: 0.7, prompt: "Plain warm greeting without questions." },
              { weight: 0.3, prompt: "Warm greeting with a casual check-in question." }
            ]
          },
          uniform: {
            prompts: ["Variant A", "Variant B"]
          }
        });
      }
    }
  });

  assert.equal(rules["ฮายๆ / Hihi"].prompts.length, 2);
  assert.deepEqual(rules["ฮายๆ / Hihi"].prompts[0], {
    prompt: "Plain warm greeting without questions.",
    weight: 0.7
  });
  assert.deepEqual(rules["ฮายๆ / Hihi"].prompts[1], {
    prompt: "Warm greeting with a casual check-in question.",
    weight: 0.3
  });
  assert.deepEqual(rules.uniform.prompts, [
    { prompt: "Variant A", weight: 1 },
    { prompt: "Variant B", weight: 1 }
  ]);

  // Rejects defining both prompt and prompts.
  await assert.rejects(
    loadTwitchRedemptions({
      TWITCH_CONFIG: {
        async get() {
          return JSON.stringify({
            bad: { prompt: "single", prompts: [{ prompt: "list", weight: 1 }] }
          });
        }
      }
    }),
    /cannot define both/
  );

  // Rejects non-positive weights and empty prompts arrays.
  await assert.rejects(
    loadTwitchRedemptions({
      TWITCH_CONFIG: {
        async get() {
          return JSON.stringify({
            bad: { prompts: [{ prompt: "zero", weight: 0 }] }
          });
        }
      }
    }),
    /invalid weight/
  );
  await assert.rejects(
    loadTwitchRedemptions({
      TWITCH_CONFIG: {
        async get() {
          return JSON.stringify({ bad: { prompts: [] } });
        }
      }
    }),
    /invalid prompts list/
  );
});

test("selectRedemptionPrompt and twitchRedemptionToMessage select variants accurately by float weight", () => {
  const rule = {
    prompt: "Plain greeting",
    prompts: [
      { weight: 0.7, prompt: "Plain greeting" },
      { weight: 0.3, prompt: "Greeting with question" }
    ],
    language: "auto",
    enabled: true
  };

  // Rolls in [0, 0.7) -> first variant; [0.7, 1) -> second variant.
  assert.equal(selectRedemptionPrompt(rule, () => 0), "Plain greeting");
  assert.equal(selectRedemptionPrompt(rule, () => 0.69), "Plain greeting");
  assert.equal(selectRedemptionPrompt(rule, () => 0.7), "Greeting with question");
  assert.equal(selectRedemptionPrompt(rule, () => 0.999999), "Greeting with question");

  // Works with arbitrary non-normalized weights (e.g., 3 and 1 -> 75% / 25%).
  const threeToOne = {
    prompt: "A",
    prompts: [
      { weight: 3, prompt: "A" },
      { weight: 1, prompt: "B" }
    ],
    language: "auto"
  };
  const msgA = twitchRedemptionToMessage({
    id: "r-a",
    broadcaster_user_id: identity.broadcasterId,
    user_id: "555",
    user_login: "viewer",
    reward: { id: "rw-1", title: "hihi" }
  }, threeToOne, identity, () => 0.74);
  const msgB = twitchRedemptionToMessage({
    id: "r-b",
    broadcaster_user_id: identity.broadcasterId,
    user_id: "555",
    user_login: "viewer",
    reward: { id: "rw-1", title: "hihi" }
  }, threeToOne, identity, () => 0.75);

  assert.equal(msgA.redemption.prompt, "A");
  assert.equal(msgB.redemption.prompt, "B");
});
