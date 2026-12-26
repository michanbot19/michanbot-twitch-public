import test from "node:test";
import assert from "node:assert/strict";
import { identity, identityEnv } from "./support/twitch-identity.js";
import {
  BOT_OAUTH_TOKEN_KEY,
  BROADCASTER_REDEMPTIONS_SCOPE,
  BROADCASTER_REDEMPTIONS_TOKEN_KEY,
  BroadcasterRedemptionsTokenError,
  OAUTH_VALIDATION_INTERVAL_MS,
  OAUTH_VALIDATION_RETRY_MS,
  OAUTH_VALIDATION_STATUS_KEY,
  clearObsoleteBroadcasterCredentials,
  finishOAuth,
  getBotAccessToken,
  getBroadcasterRedemptionsAccessToken,
  loadOAuthValidationStatus,
  runScheduledOAuthValidation,
  startBroadcasterOAuth,
  startOAuth,
  validateStoredOAuthToken
} from "../src/oauth.ts";
import { TWITCH_BROADCASTER_GRANTS_KEY } from "../src/oauth/handlers.ts";
import { loadTwitchChannelRewards } from "../src/redemptions.ts";
import { handleAdminRequest } from "../src/admin/handlers.ts";
import { handleSetupRequest } from "../src/setup/handlers.ts";
import { createAdminSessionCookie } from "../src/admin/auth.ts";
import { createSetupSessionCookie } from "../src/setup/auth.ts";
import { TWITCH_IDENTITY_KV_KEY } from "../src/config/identity.ts";
import { TWITCH_FEATURES_KEY } from "../src/admin/features.ts";

const ORIGIN = "https://twitch.example.workers.dev";
const ADMIN_TOKEN = "test-admin-secret-token-1234";
const SETUP_TOKEN = "test-setup-secret-token-1234";

function createMemoryKv(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    async get(key, type) {
      if (!store.has(key)) return null;
      const val = store.get(key);
      return type === "json" ? JSON.parse(val) : val;
    },
    async put(key, value) {
      store.set(key, String(value));
    },
    async delete(key) {
      store.delete(key);
    }
  };
}

function makeOAuthEnv(tokensInitial = {}, configInitial = {}, overrides = {}) {
  return {
    ...identityEnv,
    TWITCH_CLIENT_ID: "test-client-id",
    TWITCH_CLIENT_SECRET: "test-client-secret-value",
    TWITCH_EVENTSUB_SECRET: "test-eventsub-secret-1234",
    TWITCH_REDIRECT_URI: `${ORIGIN}/oauth/callback`,
    ADMIN_TOKEN,
    SETUP_TOKEN,
    MICHANBOT_TOKENS: createMemoryKv(tokensInitial),
    TWITCH_CONFIG: createMemoryKv({
      instructions: "Friendly test instructions.",
      ...configInitial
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
    ...overrides
  };
}

test("finishOAuth validates client_id and records initial valid status for both bot_oauth and broadcaster_redemptions_oauth", async () => {
  const originalFetch = globalThis.fetch;
  try {
    const env = makeOAuthEnv();

    // 1. Mismatched client_id is rejected with 403 and stores nothing.
    const badBotStart = await startOAuth(env);
    const badState = new URL(badBotStart.headers.get("Location")).searchParams.get("state");
    globalThis.fetch = async url => {
      if (String(url).endsWith("/token")) {
        return Response.json({
          access_token: "secret-bad-token",
          refresh_token: "secret-bad-refresh",
          expires_in: 3600,
          scope: ["user:read:chat", "user:write:chat", "user:bot"]
        });
      }
      return Response.json({
        client_id: "different-client-id",
        user_id: identity.botId,
        login: identity.botLogin,
        scopes: ["user:read:chat", "user:write:chat", "user:bot"],
        expires_in: 3600
      });
    };
    const badRes = await finishOAuth(new URL(`${ORIGIN}/oauth/callback?code=c1&state=${badState}`), env);
    assert.equal(badRes.status, 403);
    assert.equal(env.MICHANBOT_TOKENS.store.has(BOT_OAUTH_TOKEN_KEY), false);

    // 2. Valid bot OAuth stores user_id, validated_at, and valid status.
    const botStart = await startOAuth(env);
    const botState = new URL(botStart.headers.get("Location")).searchParams.get("state");
    globalThis.fetch = async url => {
      if (String(url).endsWith("/token")) {
        return Response.json({
          access_token: "bot-access-1",
          refresh_token: "bot-refresh-1",
          expires_in: 3600,
          scope: ["user:read:chat", "user:write:chat", "user:bot", "user:read:emotes"]
        });
      }
      return Response.json({
        client_id: "test-client-id",
        user_id: identity.botId,
        login: identity.botLogin,
        scopes: ["user:read:chat", "user:write:chat", "user:bot", "user:read:emotes"],
        expires_in: 3600
      });
    };
    const botRes = await finishOAuth(new URL(`${ORIGIN}/oauth/callback?code=c2&state=${botState}`), env);
    assert.equal(botRes.status, 200);
    const botRecord = JSON.parse(env.MICHANBOT_TOKENS.store.get(BOT_OAUTH_TOKEN_KEY));
    assert.equal(botRecord.user_id, identity.botId);
    assert.equal(typeof botRecord.validated_at, "number");

    // 3. Valid broadcaster redemptions OAuth stores validated_at and valid status.
    const bcStart = await startBroadcasterOAuth(env, new URL(`${ORIGIN}/oauth/broadcaster/start?feature=redemptions`));
    const bcState = new URL(bcStart.headers.get("Location")).searchParams.get("state");
    globalThis.fetch = async url => {
      if (String(url).endsWith("/token")) {
        return Response.json({
          access_token: "bc-access-1",
          refresh_token: "bc-refresh-1",
          expires_in: 3600,
          scope: [BROADCASTER_REDEMPTIONS_SCOPE]
        });
      }
      return Response.json({
        client_id: "test-client-id",
        user_id: identity.broadcasterId,
        login: identity.broadcasterLogin,
        scopes: [BROADCASTER_REDEMPTIONS_SCOPE],
        expires_in: 3600
      });
    };
    const bcRes = await finishOAuth(new URL(`${ORIGIN}/oauth/callback?code=c3&state=${bcState}`), env);
    assert.equal(bcRes.status, 200);
    const bcRecord = JSON.parse(env.MICHANBOT_TOKENS.store.get(BROADCASTER_REDEMPTIONS_TOKEN_KEY));
    assert.equal(bcRecord.user_id, identity.broadcasterId);
    assert.equal(typeof bcRecord.validated_at, "number");

    const status = await loadOAuthValidationStatus(env);
    assert.equal(status.bot.status, "valid");
    assert.equal(status.bot.userId, identity.botId);
    assert.equal(status.broadcasterRedemptions.status, "valid");
    assert.equal(status.broadcasterRedemptions.userId, identity.broadcasterId);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("runScheduledOAuthValidation validates both tokens hourly even when Core, Reminders, and Point Redemption are disabled", async () => {
  const baseTime = Date.parse("2026-12-22T01:00:00.000Z");
  const env = makeOAuthEnv(
    {
      [BOT_OAUTH_TOKEN_KEY]: JSON.stringify({
        access_token: "bot-secret-token-xyz",
        refresh_token: "bot-secret-refresh-xyz",
        expires_at: baseTime + 2 * 3600_000,
        scope: ["user:read:chat", "user:write:chat", "user:bot"]
      }),
      [BROADCASTER_REDEMPTIONS_TOKEN_KEY]: JSON.stringify({
        access_token: "bc-secret-token-xyz",
        refresh_token: "bc-secret-refresh-xyz",
        expires_at: baseTime + 2 * 3600_000,
        scope: [BROADCASTER_REDEMPTIONS_SCOPE],
        user_id: identity.broadcasterId
      })
    },
    {
      [TWITCH_FEATURES_KEY]: JSON.stringify({
        core: { enabled: false },
        redemptions: { enabled: false },
        reminders: { enabled: false }
      })
    },
    { MODULE_REMINDERS: "disabled", MODULE_REDEMPTIONS: "disabled" }
  );

  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url: String(url), auth: init?.headers?.Authorization });
    if (init?.headers?.Authorization === "OAuth bot-secret-token-xyz") {
      return Response.json({
        client_id: "test-client-id",
        user_id: identity.botId,
        login: identity.botLogin,
        scopes: ["user:read:chat", "user:write:chat", "user:bot"],
        expires_in: 7000
      });
    }
    if (init?.headers?.Authorization === "OAuth bc-secret-token-xyz") {
      return Response.json({
        client_id: "test-client-id",
        user_id: identity.broadcasterId,
        login: identity.broadcasterLogin,
        scopes: [BROADCASTER_REDEMPTIONS_SCOPE],
        expires_in: 7000
      });
    }
    throw new Error(`unexpected request: ${url}`);
  };

  // Non-5-minute tick skips immediately with zero network calls.
  const skippedTick = await runScheduledOAuthValidation(env, {
    now: baseTime + 2 * 60_000,
    request: mockFetch
  });
  assert.equal(skippedTick.skipped, true);
  assert.equal(skippedTick.reason, "outside_interval_tick");
  assert.equal(calls.length, 0);

  // First 5-minute tick validates both tokens even though Core/Reminders/Redemptions are disabled.
  const firstRun = await runScheduledOAuthValidation(env, {
    now: baseTime,
    request: mockFetch
  });
  assert.equal(firstRun.checked, true);
  assert.equal(calls.length, 2);
  assert.deepEqual(firstRun.results.map(r => [r.role, r.outcome]), [
    ["bot", "valid"],
    ["broadcasterRedemptions", "valid"]
  ]);
  // Legacy bot_oauth gets user_id backfilled on validation.
  assert.equal(JSON.parse(env.MICHANBOT_TOKENS.store.get(BOT_OAUTH_TOKEN_KEY)).user_id, identity.botId);

  // 30 minutes later: still within 55-minute window -> not due.
  const midRun = await runScheduledOAuthValidation(env, {
    now: baseTime + 30 * 60_000,
    request: mockFetch
  });
  assert.equal(midRun.skipped, true);
  assert.equal(midRun.reason, "not_due");
  assert.equal(calls.length, 2);

  // 55 minutes later: due again (guaranteed <= hourly).
  const hourlyRun = await runScheduledOAuthValidation(env, {
    now: baseTime + OAUTH_VALIDATION_INTERVAL_MS,
    request: mockFetch
  });
  assert.equal(hourlyRun.checked, true);
  assert.equal(calls.length, 4);
});

test("periodic validation distinguishes expired (refreshes + validates), revoked (cleans up), and temporary network errors (preserves token) without leaking secrets to logs", async () => {
  const baseTime = Date.parse("2026-12-22T02:00:00.000Z");
  const logged = [];
  const origLog = console.log;
  const origErr = console.error;
  console.log = (...args) => logged.push(args.join(" "));
  console.error = (...args) => logged.push(args.join(" "));

  try {
    // 1. Expired access token (401 on /validate) refreshes once and validates the new token.
    const expiredEnv = makeOAuthEnv({
      [BOT_OAUTH_TOKEN_KEY]: JSON.stringify({
        access_token: "SUPER_SECRET_OLD_BOT_TOKEN",
        refresh_token: "SUPER_SECRET_OLD_REFRESH",
        expires_at: baseTime + 3600_000,
        scope: ["user:read:chat", "user:write:chat", "user:bot"],
        user_id: identity.botId
      })
    });
    const expRes = await validateStoredOAuthToken(expiredEnv, "bot", {
      now: baseTime,
      persistStatus: true,
      request: async (url, init) => {
        const u = String(url);
        if (u.endsWith("/validate") && init?.headers?.Authorization === "OAuth SUPER_SECRET_OLD_BOT_TOKEN") {
          return Response.json({ status: 401, message: "invalid access token" }, { status: 401 });
        }
        if (u.endsWith("/token")) {
          return Response.json({
            access_token: "SUPER_SECRET_NEW_BOT_TOKEN",
            refresh_token: "SUPER_SECRET_NEW_REFRESH",
            expires_in: 14400,
            scope: ["user:read:chat", "user:write:chat", "user:bot"]
          });
        }
        if (u.endsWith("/validate") && init?.headers?.Authorization === "OAuth SUPER_SECRET_NEW_BOT_TOKEN") {
          return Response.json({
            client_id: "test-client-id",
            user_id: identity.botId,
            login: identity.botLogin,
            scopes: ["user:read:chat", "user:write:chat", "user:bot"],
            expires_in: 14400
          });
        }
        throw new Error(`unexpected ${u}`);
      }
    });
    assert.equal(expRes.outcome, "refreshed");
    const refreshedBot = JSON.parse(expiredEnv.MICHANBOT_TOKENS.store.get(BOT_OAUTH_TOKEN_KEY));
    assert.equal(refreshedBot.access_token, "SUPER_SECRET_NEW_BOT_TOKEN");
    assert.equal(refreshedBot.refresh_token, "SUPER_SECRET_NEW_REFRESH");
    assert.equal((await loadOAuthValidationStatus(expiredEnv)).bot.status, "valid");

    // 2. Revoked authorization (401 on /validate + 400 Invalid refresh token) removes stored token and marks revoked.
    const revokedEnv = makeOAuthEnv({
      [BOT_OAUTH_TOKEN_KEY]: JSON.stringify({
        access_token: "SUPER_SECRET_REVOKED_TOKEN",
        refresh_token: "SUPER_SECRET_REVOKED_REFRESH",
        expires_at: baseTime + 3600_000,
        scope: ["user:read:chat", "user:write:chat", "user:bot"],
        user_id: identity.botId
      })
    });
    const revRes = await validateStoredOAuthToken(revokedEnv, "bot", {
      now: baseTime,
      persistStatus: true,
      request: async url => {
        if (String(url).endsWith("/validate")) {
          return Response.json({ status: 401, message: "invalid access token" }, { status: 401 });
        }
        return Response.json(
          { status: 400, message: "Invalid refresh token — provider detail SENSITIVE_PROVIDER_BODY" },
          { status: 400 }
        );
      }
    });
    assert.equal(revRes.outcome, "revoked");
    assert.equal(revRes.reason, "authorization_revoked");
    assert.equal(revokedEnv.MICHANBOT_TOKENS.store.has(BOT_OAUTH_TOKEN_KEY), false, "revoked token deleted");
    assert.equal((await loadOAuthValidationStatus(revokedEnv)).bot.status, "revoked");

    // 3. Temporary network / 5xx error preserves stored credentials and schedules a 10-minute retry.
    const tempEnv = makeOAuthEnv({
      [BROADCASTER_REDEMPTIONS_TOKEN_KEY]: JSON.stringify({
        access_token: "SUPER_SECRET_BC_TOKEN",
        refresh_token: "SUPER_SECRET_BC_REFRESH",
        expires_at: baseTime + 3600_000,
        scope: [BROADCASTER_REDEMPTIONS_SCOPE],
        user_id: identity.broadcasterId
      })
    });
    const tempRun = await runScheduledOAuthValidation(tempEnv, {
      now: baseTime,
      request: async () => new Response("Service Unavailable", { status: 503 })
    });
    assert.equal(tempRun.checked, true);
    assert.equal(tempEnv.MICHANBOT_TOKENS.store.has(BROADCASTER_REDEMPTIONS_TOKEN_KEY), true, "token preserved on 503");
    assert.equal((await loadOAuthValidationStatus(tempEnv)).broadcasterRedemptions.status, "unverifiable");

    // 5 minutes later: still within 10-minute retry backoff.
    const tooSoon = await runScheduledOAuthValidation(tempEnv, {
      now: baseTime + 5 * 60_000,
      request: async () => { throw new Error("should not retry before 10 min"); }
    });
    assert.equal(tooSoon.skipped, true);

    // 10 minutes later: retries and recovers cleanly.
    const recovered = await runScheduledOAuthValidation(tempEnv, {
      now: baseTime + OAUTH_VALIDATION_RETRY_MS,
      request: async () => Response.json({
        client_id: "test-client-id",
        user_id: identity.broadcasterId,
        login: identity.broadcasterLogin,
        scopes: [BROADCASTER_REDEMPTIONS_SCOPE],
        expires_in: 3600
      })
    });
    assert.equal(recovered.checked, true);
    assert.equal((await loadOAuthValidationStatus(tempEnv)).broadcasterRedemptions.status, "valid");

    // 4. Misconfigured client secret (400 invalid client secret on refresh) must NOT delete valid user tokens.
    const badClientEnv = makeOAuthEnv({
      [BOT_OAUTH_TOKEN_KEY]: JSON.stringify({
        access_token: "SUPER_SECRET_EXPIRED_BOT",
        refresh_token: "SUPER_SECRET_VALID_REFRESH",
        expires_at: baseTime - 1000,
        scope: ["user:read:chat", "user:write:chat", "user:bot"],
        user_id: identity.botId
      })
    });
    const badClientRes = await validateStoredOAuthToken(badClientEnv, "bot", {
      now: baseTime,
      persistStatus: true,
      request: async () => Response.json({ status: 400, message: "invalid client secret" }, { status: 400 })
    });
    assert.equal(badClientRes.outcome, "unverifiable");
    assert.equal(badClientRes.reason, "invalid_client_credentials");
    assert.equal(badClientEnv.MICHANBOT_TOKENS.store.has(BOT_OAUTH_TOKEN_KEY), true);

    // Verify no secrets or raw provider error payloads appeared in logs.
    const allLogs = logged.join("\n");
    for (const sensitive of [
      "SUPER_SECRET_OLD_BOT_TOKEN",
      "SUPER_SECRET_OLD_REFRESH",
      "SUPER_SECRET_NEW_BOT_TOKEN",
      "SUPER_SECRET_NEW_REFRESH",
      "SUPER_SECRET_REVOKED_TOKEN",
      "SUPER_SECRET_REVOKED_REFRESH",
      "SUPER_SECRET_BC_TOKEN",
      "SUPER_SECRET_BC_REFRESH",
      "SENSITIVE_PROVIDER_BODY",
      "test-client-secret-value"
    ]) {
      assert.equal(allLogs.includes(sensitive), false, `log must not contain ${sensitive}`);
    }
  } finally {
    console.log = origLog;
    console.error = origErr;
  }
});

test("live token helpers preserve tokens on 5xx errors and revoke/delete on confirmed revocation or broadcaster mismatch", async () => {
  // 1. getBotAccessToken preserves token on 503, deletes on 400 Invalid refresh token.
  const botEnv503 = makeOAuthEnv({
    [BOT_OAUTH_TOKEN_KEY]: JSON.stringify({
      access_token: "old-bot",
      refresh_token: "ref-bot",
      expires_at: Date.now() - 1000
    })
  });
  await assert.rejects(
    getBotAccessToken(botEnv503, async () => new Response("error", { status: 503 })),
    /Twitch token refresh failed: 503/
  );
  assert.equal(botEnv503.MICHANBOT_TOKENS.store.has(BOT_OAUTH_TOKEN_KEY), true);

  const botEnvRevoked = makeOAuthEnv({
    [BOT_OAUTH_TOKEN_KEY]: JSON.stringify({
      access_token: "old-bot",
      refresh_token: "ref-bot",
      expires_at: Date.now() - 1000
    })
  });
  await assert.rejects(
    getBotAccessToken(botEnvRevoked, async () => Response.json({ status: 400, message: "Invalid refresh token" }, { status: 400 })),
    /Twitch token refresh failed: 400/
  );
  assert.equal(botEnvRevoked.MICHANBOT_TOKENS.store.has(BOT_OAUTH_TOKEN_KEY), false);
  assert.equal((await loadOAuthValidationStatus(botEnvRevoked)).bot.status, "revoked");

  // 2. loadTwitchChannelRewards treats refresh 503 as temporary "error" (keeps tokenStored: true).
  const bcEnv503 = makeOAuthEnv({
    [BROADCASTER_REDEMPTIONS_TOKEN_KEY]: JSON.stringify({
      access_token: "old-bc",
      refresh_token: "ref-bc",
      expires_at: Date.now() - 1000,
      scope: [BROADCASTER_REDEMPTIONS_SCOPE],
      user_id: identity.broadcasterId
    })
  });
  const tempRewardRes = await loadTwitchChannelRewards(bcEnv503, {
    request: async () => new Response("Service Unavailable", { status: 503 })
  });
  assert.equal(tempRewardRes.status, "error");
  assert.equal(tempRewardRes.tokenStored, true);
  assert.equal(bcEnv503.MICHANBOT_TOKENS.store.has(BROADCASTER_REDEMPTIONS_TOKEN_KEY), true);

  // 3. Stale broadcaster_redemptions_oauth belonging to a different broadcaster is rejected AND deleted.
  const mismatchEnv = makeOAuthEnv({
    [BROADCASTER_REDEMPTIONS_TOKEN_KEY]: JSON.stringify({
      access_token: "other-broadcaster-token",
      refresh_token: "other-broadcaster-refresh",
      expires_at: Date.now() + 3600_000,
      scope: [BROADCASTER_REDEMPTIONS_SCOPE],
      user_id: "999999999"
    })
  });
  await assert.rejects(
    getBroadcasterRedemptionsAccessToken(mismatchEnv, {
      expectedBroadcasterId: identity.broadcasterId,
      request: async () => { throw new Error("must not call network on mismatch"); }
    }),
    err => err instanceof BroadcasterRedemptionsTokenError && err.reason === "account_mismatch"
  );
  assert.equal(
    mismatchEnv.MICHANBOT_TOKENS.store.has(BROADCASTER_REDEMPTIONS_TOKEN_KEY),
    false,
    "stale mismatched broadcaster token must be deleted"
  );
});

test("changing broadcaster identity in /admin/api/identity and /setup/api/identity removes obsolete broadcaster credentials while keeping credentials when unchanged", async () => {
  const resolveFetch = async url => {
    const u = String(url);
    if (u.includes("/oauth2/token")) {
      return Response.json({ access_token: "app-token", expires_in: 3600 });
    }
    if (u.includes("/helix/users")) {
      return Response.json({
        data: [
          { id: "100000001", login: "example_streamer", display_name: "Example_Streamer" },
          { id: "300000003", login: "new_streamer", display_name: "New_Streamer" },
          { id: "200000002", login: "example_bot", display_name: "Example_Bot" }
        ]
      });
    }
    throw new Error(`unexpected ${u}`);
  };

  // KV-managed identity mode (no Wrangler env vars overriding identity).
  const env = makeOAuthEnv(
    {
      [BOT_OAUTH_TOKEN_KEY]: JSON.stringify({
        access_token: "bot-tok",
        refresh_token: "bot-ref",
        expires_at: Date.now() + 3600_000,
        scope: ["user:read:chat", "user:write:chat", "user:bot"]
      }),
      [BROADCASTER_REDEMPTIONS_TOKEN_KEY]: JSON.stringify({
        access_token: "old-streamer-token",
        refresh_token: "old-streamer-refresh",
        expires_at: Date.now() + 3600_000,
        scope: [BROADCASTER_REDEMPTIONS_SCOPE],
        user_id: "100000001"
      })
    },
    {
      [TWITCH_IDENTITY_KV_KEY]: JSON.stringify({
        broadcasterId: "100000001",
        broadcasterLogin: "example_streamer",
        botId: "200000002",
        botLogin: "example_bot"
      }),
      [TWITCH_BROADCASTER_GRANTS_KEY]: JSON.stringify({
        "channel:bot": 1000,
        "channel:read:redemptions": 1000
      })
    },
    {
      TWITCH_BROADCASTER_ID: "",
      TWITCH_BROADCASTER_LOGIN: "",
      TWITCH_BOT_ID: "",
      TWITCH_BOT_LOGIN: ""
    }
  );

  const adminCookie = (await createAdminSessionCookie(ADMIN_TOKEN, new URL(ORIGIN))).split(";")[0];

  // Saving the SAME broadcaster keeps existing broadcaster credentials intact.
  const sameRes = await handleAdminRequest(
    new Request(`${ORIGIN}/admin/api/identity`, {
      method: "POST",
      headers: {
        Cookie: adminCookie,
        Origin: ORIGIN,
        "X-Requested-With": "michanbot-admin",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ broadcasterLogin: "example_streamer", botLogin: "example_bot" })
    }),
    new URL(`${ORIGIN}/admin/api/identity`),
    env,
    resolveFetch
  );
  assert.equal(sameRes.status, 200);
  const sameBody = await sameRes.json();
  assert.equal(sameBody.broadcasterCredentialsCleared, false);
  assert.equal(env.MICHANBOT_TOKENS.store.has(BROADCASTER_REDEMPTIONS_TOKEN_KEY), true);

  // Changing broadcaster to new_streamer (300000003) removes obsolete broadcaster token & grants.
  const changedRes = await handleAdminRequest(
    new Request(`${ORIGIN}/admin/api/identity`, {
      method: "POST",
      headers: {
        Cookie: adminCookie,
        Origin: ORIGIN,
        "X-Requested-With": "michanbot-admin",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ broadcasterLogin: "new_streamer", botLogin: "example_bot" })
    }),
    new URL(`${ORIGIN}/admin/api/identity`),
    env,
    resolveFetch
  );
  assert.equal(changedRes.status, 200);
  const changedBody = await changedRes.json();
  assert.equal(changedBody.broadcasterCredentialsCleared, true);
  assert.equal(env.MICHANBOT_TOKENS.store.has(BROADCASTER_REDEMPTIONS_TOKEN_KEY), false);
  assert.equal(env.TWITCH_CONFIG.store.has(TWITCH_BROADCASTER_GRANTS_KEY), false);
  assert.equal(env.MICHANBOT_TOKENS.store.has(BOT_OAUTH_TOKEN_KEY), true, "bot_oauth remains untouched");

  // Same cleanup applies during /setup/api/identity.
  await env.MICHANBOT_TOKENS.put(BROADCASTER_REDEMPTIONS_TOKEN_KEY, JSON.stringify({
    access_token: "stale-setup-token",
    scope: [BROADCASTER_REDEMPTIONS_SCOPE],
    user_id: "300000003"
  }));
  const setupCookie = (await createSetupSessionCookie(SETUP_TOKEN, new URL(ORIGIN))).split(";")[0];
  const setupRes = await handleSetupRequest(
    new Request(`${ORIGIN}/setup/api/identity`, {
      method: "POST",
      headers: {
        Cookie: setupCookie,
        Origin: ORIGIN,
        "X-Requested-With": "michanbot-setup",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ broadcasterLogin: "example_streamer", botLogin: "example_bot" })
    }),
    new URL(`${ORIGIN}/setup/api/identity`),
    env,
    resolveFetch
  );
  assert.equal(setupRes.status, 200);
  assert.equal((await setupRes.json()).broadcasterCredentialsCleared, true);
  assert.equal(env.MICHANBOT_TOKENS.store.has(BROADCASTER_REDEMPTIONS_TOKEN_KEY), false);
});

test("/admin surfaces revoked OAuth reauthorization status and retains broadcaster token when Point Redemption is temporarily disabled", async () => {
  const adminCookie = (await createAdminSessionCookie(ADMIN_TOKEN, new URL(ORIGIN))).split(";")[0];
  const mockTwitchFetch = async url => {
    const u = String(url);
    if (u.includes("/oauth2/token")) {
      return Response.json({ access_token: "app-token", expires_in: 3600 });
    }
    if (u.includes("/helix/eventsub/subscriptions")) {
      return Response.json({ data: [] });
    }
    if (u.includes("/helix/users")) {
      return Response.json({ data: [] });
    }
    if (u.includes("/helix/chat/emotes")) {
      return Response.json({ data: [] });
    }
    throw new Error(`unexpected ${u}`);
  };

  // 1. Revoked bot and broadcaster tokens surface clear reauthorization signals in /admin/api/config.
  const revokedEnv = makeOAuthEnv({
    [OAUTH_VALIDATION_STATUS_KEY]: JSON.stringify({
      bot: {
        status: "revoked",
        reason: "authorization_revoked",
        checkedAt: 1700000000000,
        lastValidAt: 1699996400000,
        userId: identity.botId
      },
      broadcasterRedemptions: {
        status: "revoked",
        reason: "authorization_revoked",
        checkedAt: 1700000000000,
        lastValidAt: 1699996400000,
        userId: identity.broadcasterId
      }
    })
  });
  const cfgRes = await handleAdminRequest(
    new Request(`${ORIGIN}/admin/api/config`, {
      method: "GET",
      headers: { Cookie: adminCookie }
    }),
    new URL(`${ORIGIN}/admin/api/config`),
    revokedEnv,
    mockTwitchFetch
  );
  assert.equal(cfgRes.status, 200);
  const cfg = await cfgRes.json();
  assert.equal(cfg.accounts.bot.connected, false);
  assert.equal(cfg.accounts.bot.reauthorizationRequired, true);
  assert.equal(cfg.accounts.bot.tokenValidation.status, "revoked");
  assert.match(cfg.accounts.bot.statusMessage, /revoked/i);
  assert.equal(cfg.accounts.broadcaster.redemptionsTokenStatus, "revoked");
  assert.equal(cfg.redemptions.channelRewardsStatus, "needs_auth");
  assert.match(cfg.redemptions.channelRewardsError, /revoked/i);

  // 2. Temporarily disabling Point Redemption retains broadcaster_redemptions_oauth without forcing reauthorization.
  const toggleEnv = makeOAuthEnv({
    [BROADCASTER_REDEMPTIONS_TOKEN_KEY]: JSON.stringify({
      access_token: "bc-retained",
      refresh_token: "bc-retained-ref",
      expires_at: Date.now() + 3600_000,
      scope: [BROADCASTER_REDEMPTIONS_SCOPE],
      user_id: identity.broadcasterId
    })
  });
  const toggleOff = await handleAdminRequest(
    new Request(`${ORIGIN}/admin/api/features/toggle`, {
      method: "POST",
      headers: {
        Cookie: adminCookie,
        Origin: ORIGIN,
        "X-Requested-With": "michanbot-admin",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ featureId: "redemptions", enabled: false })
    }),
    new URL(`${ORIGIN}/admin/api/features/toggle`),
    toggleEnv,
    mockTwitchFetch
  );
  assert.equal(toggleOff.status, 200);
  assert.equal(
    toggleEnv.MICHANBOT_TOKENS.store.has(BROADCASTER_REDEMPTIONS_TOKEN_KEY),
    true,
    "disabling Point Redemption must not delete broadcaster_redemptions_oauth"
  );

  // Also ensure clearObsoleteBroadcasterCredentials is a no-op when broadcaster ID matches.
  assert.equal(
    await clearObsoleteBroadcasterCredentials(toggleEnv, {
      previousBroadcasterId: identity.broadcasterId,
      nextBroadcasterId: identity.broadcasterId
    }),
    false
  );
  assert.equal(toggleEnv.MICHANBOT_TOKENS.store.has(BROADCASTER_REDEMPTIONS_TOKEN_KEY), true);
});

function createDeferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

function createTrackedMemoryKv(initial = {}) {
  const store = new Map(Object.entries(initial));
  const puts = [];
  const deletes = [];
  return {
    store,
    puts,
    deletes,
    async get(key, type) {
      if (!store.has(key)) return null;
      const val = store.get(key);
      return type === "json" ? JSON.parse(val) : val;
    },
    async put(key, value) {
      puts.push(key);
      store.set(key, String(value));
    },
    async delete(key) {
      deletes.push(key);
      store.delete(key);
    }
  };
}

test("concurrent scheduled validation and on-demand refresh never delete newer valid credentials (bot and broadcaster, both directions)", async () => {
  const now = Date.now();
  const expiredAt = now - 60_000;

  // 1. Reproduced scenario (bot): scheduled validation & chat delivery read same expired token;
  //    scheduled validation refreshes and stores new token (with at most 1 KV write to bot_oauth);
  //    concurrent chat delivery's stale refresh fails 400 -> must NOT delete new token and recovers.
  const botKv1 = createTrackedMemoryKv({
    [BOT_OAUTH_TOKEN_KEY]: JSON.stringify({
      access_token: "bot-access-v1",
      refresh_token: "bot-refresh-v1",
      expires_at: expiredAt,
      scope: ["user:read:chat", "user:write:chat", "user:bot"],
      user_id: identity.botId
    })
  });
  const botEnvScheduled = makeOAuthEnv({}, {}, { MICHANBOT_TOKENS: botKv1 });
  const botEnvDelivery = makeOAuthEnv({}, {}, { MICHANBOT_TOKENS: botKv1 });

  let botRefreshConsumed = false;
  const deliveryAtTokenFetch = createDeferred();
  const allowDeliveryFailure = createDeferred();

  const scheduledFetch = async (url, init) => {
    const u = String(url);
    if (u.endsWith("/oauth2/token")) {
      assert.equal(init.body.get("refresh_token"), "bot-refresh-v1");
      assert.equal(botRefreshConsumed, false);
      botRefreshConsumed = true;
      return Response.json({
        access_token: "bot-access-v2",
        refresh_token: "bot-refresh-v2",
        expires_in: 14400,
        scope: ["user:read:chat", "user:write:chat", "user:bot"]
      });
    }
    if (u.endsWith("/oauth2/validate") && init?.headers?.Authorization === "OAuth bot-access-v2") {
      return Response.json({
        client_id: "test-client-id",
        user_id: identity.botId,
        login: identity.botLogin,
        scopes: ["user:read:chat", "user:write:chat", "user:bot"],
        expires_in: 14400
      });
    }
    throw new Error(`unexpected scheduled fetch: ${u}`);
  };

  const deliveryFetch = async (url, init) => {
    const u = String(url);
    if (u.endsWith("/oauth2/token")) {
      assert.equal(init.body.get("refresh_token"), "bot-refresh-v1");
      deliveryAtTokenFetch.resolve();
      await allowDeliveryFailure.promise;
      return Response.json({ status: 400, message: "Invalid refresh token" }, { status: 400 });
    }
    throw new Error(`unexpected delivery fetch: ${u}`);
  };

  // Start chat delivery first so it reads v1 and pauses at /oauth2/token.
  const deliveryPromise = getBotAccessToken(botEnvDelivery, deliveryFetch);
  await deliveryAtTokenFetch.promise;

  // Now run scheduled validation on the same expired v1 token; it refreshes & stores v2.
  const schedRun = await runScheduledOAuthValidation(botEnvScheduled, {
    now,
    force: true,
    request: scheduledFetch
  });
  assert.equal(schedRun.checked, true);
  assert.equal(schedRun.results[0].outcome, "refreshed");
  // Respects Cloudflare KV's 1 write/second per-key limit: at most 1 write to bot_oauth.
  assert.equal(
    botKv1.puts.filter(key => key === BOT_OAUTH_TOKEN_KEY).length,
    1,
    "scheduled refresh must write bot_oauth at most once"
  );

  // Release chat delivery's stale 400 refresh failure.
  allowDeliveryFailure.resolve();
  const recoveredToken = await deliveryPromise;
  assert.equal(recoveredToken, "bot-access-v2", "chat delivery recovers using the newly stored token");
  assert.equal(botKv1.deletes.length, 0, "stale refresh failure must never delete newer credentials");
  const storedBot1 = JSON.parse(botKv1.store.get(BOT_OAUTH_TOKEN_KEY));
  assert.equal(storedBot1.access_token, "bot-access-v2");
  assert.equal(storedBot1.refresh_token, "bot-refresh-v2");
  assert.equal((await loadOAuthValidationStatus(botEnvScheduled)).bot.status, "valid");

  // 2. Reverse direction (bot): on-demand refresh succeeds first, scheduled validation fails 400 ->
  //    preserves v2, validates v2 once against /oauth2/validate, and marks status valid.
  const botKv2 = createTrackedMemoryKv({
    [BOT_OAUTH_TOKEN_KEY]: JSON.stringify({
      access_token: "bot-access-r1",
      refresh_token: "bot-refresh-r1",
      expires_at: expiredAt,
      scope: ["user:read:chat", "user:write:chat", "user:bot"],
      user_id: identity.botId
    })
  });
  const envA = makeOAuthEnv({}, {}, { MICHANBOT_TOKENS: botKv2 });
  const envB = makeOAuthEnv({}, {}, { MICHANBOT_TOKENS: botKv2 });

  const schedAtToken = createDeferred();
  const allowSchedFail = createDeferred();
  const validatedTokens = [];

  const reverseSchedPromise = runScheduledOAuthValidation(envA, {
    now,
    force: true,
    request: async (url, init) => {
      const u = String(url);
      if (u.endsWith("/oauth2/token")) {
        schedAtToken.resolve();
        await allowSchedFail.promise;
        return Response.json({ status: 400, message: "Invalid refresh token" }, { status: 400 });
      }
      if (u.endsWith("/oauth2/validate")) {
        validatedTokens.push(init?.headers?.Authorization);
        assert.equal(init?.headers?.Authorization, "OAuth bot-access-r2");
        return Response.json({
          client_id: "test-client-id",
          user_id: identity.botId,
          login: identity.botLogin,
          scopes: ["user:read:chat", "user:write:chat", "user:bot"],
          expires_in: 14400
        });
      }
      throw new Error(`unexpected ${u}`);
    }
  });
  await schedAtToken.promise;

  // On-demand chat delivery refreshes r1 -> r2 first.
  const hotToken = await getBotAccessToken(envB, async () => Response.json({
    access_token: "bot-access-r2",
    refresh_token: "bot-refresh-r2",
    expires_in: 14400,
    scope: ["user:read:chat", "user:write:chat", "user:bot"]
  }));
  assert.equal(hotToken, "bot-access-r2");

  // Release scheduled validation's stale 400 failure.
  allowSchedFail.resolve();
  const reverseSched = await reverseSchedPromise;
  assert.equal(reverseSched.checked, true);
  assert.equal(reverseSched.results[0].outcome, "valid");
  assert.equal(botKv2.deletes.length, 0);
  assert.deepEqual(validatedTokens, ["OAuth bot-access-r2"]);
  assert.equal(JSON.parse(botKv2.store.get(BOT_OAUTH_TOKEN_KEY)).access_token, "bot-access-r2");
  assert.equal((await loadOAuthValidationStatus(envA)).bot.status, "valid");

  // 3. Broadcaster token: scheduled validation refreshes first, concurrent on-demand
  //    getBroadcasterRedemptionsAccessToken fails 400 -> preserves v2 and recovers.
  const bcKv = createTrackedMemoryKv({
    [BROADCASTER_REDEMPTIONS_TOKEN_KEY]: JSON.stringify({
      access_token: "bc-access-v1",
      refresh_token: "bc-refresh-v1",
      expires_at: expiredAt,
      scope: [BROADCASTER_REDEMPTIONS_SCOPE],
      user_id: identity.broadcasterId
    })
  });
  const bcEnvSched = makeOAuthEnv({}, {}, { MICHANBOT_TOKENS: bcKv });
  const bcEnvAdmin = makeOAuthEnv({}, {}, { MICHANBOT_TOKENS: bcKv });

  const adminAtToken = createDeferred();
  const allowAdminFail = createDeferred();

  const adminTokenPromise = getBroadcasterRedemptionsAccessToken(bcEnvAdmin, {
    expectedBroadcasterId: identity.broadcasterId,
    request: async () => {
      adminAtToken.resolve();
      await allowAdminFail.promise;
      return Response.json({ status: 400, message: "Invalid refresh token" }, { status: 400 });
    }
  });
  await adminAtToken.promise;

  const bcSchedRes = await validateStoredOAuthToken(bcEnvSched, "broadcasterRedemptions", {
    now,
    persistStatus: true,
    request: async (url, init) => {
      const u = String(url);
      if (u.endsWith("/oauth2/token")) {
        return Response.json({
          access_token: "bc-access-v2",
          refresh_token: "bc-refresh-v2",
          expires_in: 14400,
          scope: [BROADCASTER_REDEMPTIONS_SCOPE]
        });
      }
      if (u.endsWith("/oauth2/validate") && init?.headers?.Authorization === "OAuth bc-access-v2") {
        return Response.json({
          client_id: "test-client-id",
          user_id: identity.broadcasterId,
          login: identity.broadcasterLogin,
          scopes: [BROADCASTER_REDEMPTIONS_SCOPE],
          expires_in: 14400
        });
      }
      throw new Error(`unexpected ${u}`);
    }
  });
  assert.equal(bcSchedRes.outcome, "refreshed");
  assert.equal(bcKv.puts.filter(key => key === BROADCASTER_REDEMPTIONS_TOKEN_KEY).length, 1);

  allowAdminFail.resolve();
  const recoveredBcToken = await adminTokenPromise;
  assert.equal(recoveredBcToken, "bc-access-v2");
  assert.equal(bcKv.deletes.length, 0);
  assert.equal(JSON.parse(bcKv.store.get(BROADCASTER_REDEMPTIONS_TOKEN_KEY)).access_token, "bc-access-v2");
  assert.equal((await loadOAuthValidationStatus(bcEnvSched)).broadcasterRedemptions.status, "valid");

  // 4. loadTwitchChannelRewards 401 retry reuses concurrently rotated broadcaster token without redundant refresh.
  const rewardsKv = createTrackedMemoryKv({
    [BROADCASTER_REDEMPTIONS_TOKEN_KEY]: JSON.stringify({
      access_token: "bc-helix-v1",
      refresh_token: "bc-helix-ref-v1",
      expires_at: now + 3600_000,
      scope: [BROADCASTER_REDEMPTIONS_SCOPE],
      user_id: identity.broadcasterId
    })
  });
  const rewardsEnv = makeOAuthEnv({}, {}, { MICHANBOT_TOKENS: rewardsKv });
  let helixAttempts = 0;
  const rewardResult = await loadTwitchChannelRewards(rewardsEnv, {
    request: async (url, init) => {
      const u = String(url);
      if (u.includes("/oauth2/token")) {
        throw new Error("must not force-refresh when KV already has a rotated token");
      }
      helixAttempts += 1;
      if (helixAttempts === 1) {
        assert.equal(init.headers.Authorization, "Bearer bc-helix-v1");
        // Simulate another worker rotating KV right before this retry.
        await rewardsKv.put(BROADCASTER_REDEMPTIONS_TOKEN_KEY, JSON.stringify({
          access_token: "bc-helix-v2",
          refresh_token: "bc-helix-ref-v2",
          expires_at: now + 14400_000,
          scope: [BROADCASTER_REDEMPTIONS_SCOPE],
          user_id: identity.broadcasterId
        }));
        return Response.json({ status: 401, message: "Invalid OAuth token" }, { status: 401 });
      }
      assert.equal(init.headers.Authorization, "Bearer bc-helix-v2");
      return Response.json({ data: [{ id: "rw-rotated", title: "Hydrate", cost: 100, is_enabled: true }] });
    }
  });
  assert.equal(rewardResult.status, "ok");
  assert.equal(helixAttempts, 2);
  assert.equal(rewardsKv.deletes.length, 0);
});

test("reauthorization during an in-progress validation never deletes or overwrites the newly authorized credentials or status", async () => {
  const originalFetch = globalThis.fetch;
  try {
    const baseTime = Date.now() - 60_000;

    // 1. Bot reauthorization completes while old validation fails refresh with 400.
    const kvRevokeRace = createTrackedMemoryKv({
      [BOT_OAUTH_TOKEN_KEY]: JSON.stringify({
        access_token: "bot-old-token",
        refresh_token: "bot-old-refresh",
        expires_at: baseTime - 1000,
        scope: ["user:read:chat", "user:write:chat", "user:bot"],
        user_id: identity.botId,
        validated_at: baseTime - 3600_000
      })
    });
    const env1 = makeOAuthEnv({}, {}, { MICHANBOT_TOKENS: kvRevokeRace });
    const validationAtRefresh = createDeferred();
    const allowOldFail = createDeferred();

    const oldValidationPromise = runScheduledOAuthValidation(env1, {
      now: baseTime,
      force: true,
      request: async url => {
        if (String(url).endsWith("/oauth2/token")) {
          validationAtRefresh.resolve();
          await allowOldFail.promise;
          return Response.json({ status: 400, message: "Invalid refresh token" }, { status: 400 });
        }
        throw new Error(`unexpected ${url}`);
      }
    });
    await validationAtRefresh.promise;

    // Operator completes bot reauthorization via /oauth/callback (with new scope).
    const startRes = await startOAuth(env1, new URL(`${ORIGIN}/oauth/start?feature=follows`));
    const state = new URL(startRes.headers.get("Location")).searchParams.get("state");
    globalThis.fetch = async url => {
      if (String(url).endsWith("/oauth2/token")) {
        return Response.json({
          access_token: "bot-reauth-token",
          refresh_token: "bot-reauth-refresh",
          expires_in: 14400,
          scope: ["user:read:chat", "user:write:chat", "user:bot", "user:read:emotes", "moderator:read:followers"]
        });
      }
      return Response.json({
        client_id: "test-client-id",
        user_id: identity.botId,
        login: identity.botLogin,
        scopes: ["user:read:chat", "user:write:chat", "user:bot", "user:read:emotes", "moderator:read:followers"],
        expires_in: 14400
      });
    };
    const finishRes = await finishOAuth(new URL(`${ORIGIN}/oauth/callback?code=c-reauth&state=${state}`), env1);
    assert.equal(finishRes.status, 200);

    // Release the older validation's stale 400 failure.
    allowOldFail.resolve();
    const oldValRun = await oldValidationPromise;
    assert.equal(oldValRun.checked, true);
    assert.equal(kvRevokeRace.deletes.filter(key => key === BOT_OAUTH_TOKEN_KEY).length, 0);
    const savedBot = JSON.parse(kvRevokeRace.store.get(BOT_OAUTH_TOKEN_KEY));
    assert.equal(savedBot.access_token, "bot-reauth-token");
    assert.equal(savedBot.refresh_token, "bot-reauth-refresh");
    assert.ok(savedBot.scope.includes("moderator:read:followers"));
    assert.equal((await loadOAuthValidationStatus(env1)).bot.status, "valid");

    // 2. Broadcaster reauthorization completes while old validation SUCCEEDS refreshing the old token ->
    //    stale validation must NOT overwrite the newly reauthorized credentials.
    const kvWriteRace = createTrackedMemoryKv({
      [BROADCASTER_REDEMPTIONS_TOKEN_KEY]: JSON.stringify({
        access_token: "bc-old-token",
        refresh_token: "bc-old-refresh",
        expires_at: baseTime - 1000,
        scope: [BROADCASTER_REDEMPTIONS_SCOPE],
        user_id: identity.broadcasterId,
        validated_at: baseTime - 3600_000
      })
    });
    const env2 = makeOAuthEnv({}, {}, { MICHANBOT_TOKENS: kvWriteRace });
    const bcValAtRefresh = createDeferred();
    const allowBcValComplete = createDeferred();

    const oldBcValPromise = runScheduledOAuthValidation(env2, {
      now: baseTime,
      force: true,
      request: async (url, init) => {
        const u = String(url);
        if (u.endsWith("/oauth2/token")) {
          bcValAtRefresh.resolve();
          await allowBcValComplete.promise;
          return Response.json({
            access_token: "bc-stale-refreshed-token",
            refresh_token: "bc-stale-refreshed-refresh",
            expires_in: 14400,
            scope: [BROADCASTER_REDEMPTIONS_SCOPE]
          });
        }
        if (u.endsWith("/oauth2/validate") && init?.headers?.Authorization === "OAuth bc-stale-refreshed-token") {
          return Response.json({
            client_id: "test-client-id",
            user_id: identity.broadcasterId,
            login: identity.broadcasterLogin,
            scopes: [BROADCASTER_REDEMPTIONS_SCOPE],
            expires_in: 14400
          });
        }
        throw new Error(`unexpected ${u}`);
      }
    });
    await bcValAtRefresh.promise;

    const bcStart = await startBroadcasterOAuth(env2, new URL(`${ORIGIN}/oauth/broadcaster/start?feature=redemptions`));
    const bcState = new URL(bcStart.headers.get("Location")).searchParams.get("state");
    globalThis.fetch = async url => {
      if (String(url).endsWith("/oauth2/token")) {
        return Response.json({
          access_token: "bc-reauth-token",
          refresh_token: "bc-reauth-refresh",
          expires_in: 14400,
          scope: [BROADCASTER_REDEMPTIONS_SCOPE]
        });
      }
      return Response.json({
        client_id: "test-client-id",
        user_id: identity.broadcasterId,
        login: identity.broadcasterLogin,
        scopes: [BROADCASTER_REDEMPTIONS_SCOPE],
        expires_in: 14400
      });
    };
    const bcFinish = await finishOAuth(new URL(`${ORIGIN}/oauth/callback?code=c-bc&state=${bcState}`), env2);
    assert.equal(bcFinish.status, 200);

    allowBcValComplete.resolve();
    await oldBcValPromise;

    const savedBc = JSON.parse(kvWriteRace.store.get(BROADCASTER_REDEMPTIONS_TOKEN_KEY));
    assert.equal(savedBc.access_token, "bc-reauth-token", "stale refresh must not overwrite newer reauthorization");
    assert.equal(savedBc.refresh_token, "bc-reauth-refresh");
    assert.equal((await loadOAuthValidationStatus(env2)).broadcasterRedemptions.status, "valid");

    // 3. Reauthorization completes while older validation receives HTTP 503 (unverifiable) ->
    //    must NOT downgrade the newly reauthorized valid status to unverifiable.
    const kv503Race = createTrackedMemoryKv({
      [BOT_OAUTH_TOKEN_KEY]: JSON.stringify({
        access_token: "bot-old-503",
        refresh_token: "bot-old-503-ref",
        expires_at: baseTime + 3600_000,
        scope: ["user:read:chat", "user:write:chat", "user:bot"],
        user_id: identity.botId,
        validated_at: baseTime - 3600_000
      })
    });
    const env3 = makeOAuthEnv({}, {}, { MICHANBOT_TOKENS: kv503Race });
    const atValidate503 = createDeferred();
    const allow503 = createDeferred();

    const old503Promise = runScheduledOAuthValidation(env3, {
      now: baseTime,
      force: true,
      request: async () => {
        atValidate503.resolve();
        await allow503.promise;
        return new Response("Service Unavailable", { status: 503 });
      }
    });
    await atValidate503.promise;

    const s3 = await startOAuth(env3);
    const st3 = new URL(s3.headers.get("Location")).searchParams.get("state");
    globalThis.fetch = async url => {
      if (String(url).endsWith("/oauth2/token")) {
        return Response.json({
          access_token: "bot-fresh-after-503",
          refresh_token: "bot-fresh-after-503-ref",
          expires_in: 14400,
          scope: ["user:read:chat", "user:write:chat", "user:bot"]
        });
      }
      return Response.json({
        client_id: "test-client-id",
        user_id: identity.botId,
        login: identity.botLogin,
        scopes: ["user:read:chat", "user:write:chat", "user:bot"],
        expires_in: 14400
      });
    };
    assert.equal((await finishOAuth(new URL(`${ORIGIN}/oauth/callback?code=c3&state=${st3}`), env3)).status, 200);

    allow503.resolve();
    await old503Promise;
    assert.equal(JSON.parse(kv503Race.store.get(BOT_OAUTH_TOKEN_KEY)).access_token, "bot-fresh-after-503");
    assert.equal((await loadOAuthValidationStatus(env3)).bot.status, "valid");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("cross-PoP stale KV edge cache does not delete newer credentials when oauth_validation_status reflects a newer validation", async () => {
  const now = Date.now();
  const staleBotRecord = {
    access_token: "stale-edge-bot-token",
    refresh_token: "stale-edge-bot-refresh",
    expires_at: now - 30_000,
    scope: ["user:read:chat", "user:write:chat", "user:bot"],
    user_id: identity.botId,
    validated_at: now - 4 * 3600_000
  };
  const staleBcRecord = {
    access_token: "stale-edge-bc-token",
    refresh_token: "stale-edge-bc-refresh",
    expires_at: now - 30_000,
    scope: [BROADCASTER_REDEMPTIONS_SCOPE],
    user_id: identity.broadcasterId,
    validated_at: now - 4 * 3600_000
  };

  // Simulate PoP B where token keys still serve stale cached records for up to 60s,
  // while a cold read of oauth_validation_status sees PoP A's fresh validation.
  const deletes = [];
  const statusWrites = [];
  const statusSnapshot = JSON.stringify({
    bot: {
      status: "valid",
      reason: null,
      checkedAt: now - 5_000,
      lastValidAt: now - 5_000,
      userId: identity.botId
    },
    broadcasterRedemptions: {
      status: "valid",
      reason: null,
      checkedAt: now - 5_000,
      lastValidAt: now - 5_000,
      userId: identity.broadcasterId
    }
  });
  const staleEdgeKv = {
    async get(key, type) {
      if (key === BOT_OAUTH_TOKEN_KEY) {
        return type === "json" ? { ...staleBotRecord } : JSON.stringify(staleBotRecord);
      }
      if (key === BROADCASTER_REDEMPTIONS_TOKEN_KEY) {
        return type === "json" ? { ...staleBcRecord } : JSON.stringify(staleBcRecord);
      }
      if (key === OAUTH_VALIDATION_STATUS_KEY) {
        return statusSnapshot;
      }
      return null;
    },
    async put(key, value) {
      if (key === OAUTH_VALIDATION_STATUS_KEY) statusWrites.push(JSON.parse(value));
    },
    async delete(key) {
      deletes.push(key);
    }
  };

  const env = makeOAuthEnv({}, {}, { MICHANBOT_TOKENS: staleEdgeKv });

  await assert.rejects(
    getBotAccessToken(env, async () => Response.json({ status: 400, message: "Invalid refresh token" }, { status: 400 })),
    /Twitch token refresh failed: 400/
  );
  await assert.rejects(
    getBroadcasterRedemptionsAccessToken(env, {
      expectedBroadcasterId: identity.broadcasterId,
      request: async () => Response.json({ status: 400, message: "Invalid refresh token" }, { status: 400 })
    }),
    err => err instanceof BroadcasterRedemptionsTokenError && err.reason === "temporary_error"
  );

  assert.deepEqual(deletes, [], "must not delete central KV credentials when oauth_validation_status proves a newer validation");
  assert.deepEqual(statusWrites, [], "must not overwrite valid status with revoked on stale edge-cache reads");
});

test("genuine revocation, temporary upstream failures, and independent bot vs broadcaster handling behave correctly", async () => {
  const now = Date.now();

  // 1. Genuine broadcaster revocation deletes broadcaster_redemptions_oauth while leaving bot_oauth intact.
  const kv1 = createTrackedMemoryKv({
    [BOT_OAUTH_TOKEN_KEY]: JSON.stringify({
      access_token: "bot-healthy",
      refresh_token: "bot-healthy-ref",
      expires_at: now + 2 * 3600_000,
      scope: ["user:read:chat", "user:write:chat", "user:bot"],
      user_id: identity.botId
    }),
    [BROADCASTER_REDEMPTIONS_TOKEN_KEY]: JSON.stringify({
      access_token: "bc-revoked",
      refresh_token: "bc-revoked-ref",
      expires_at: now - 10_000,
      scope: [BROADCASTER_REDEMPTIONS_SCOPE],
      user_id: identity.broadcasterId
    })
  });
  const env1 = makeOAuthEnv({}, {}, { MICHANBOT_TOKENS: kv1 });

  await assert.rejects(
    getBroadcasterRedemptionsAccessToken(env1, {
      expectedBroadcasterId: identity.broadcasterId,
      request: async () => Response.json({ status: 400, message: "Invalid refresh token" }, { status: 400 })
    }),
    err => err instanceof BroadcasterRedemptionsTokenError && err.reason === "refresh_failed"
  );
  assert.equal(kv1.store.has(BROADCASTER_REDEMPTIONS_TOKEN_KEY), false, "genuinely revoked broadcaster token removed");
  assert.equal(kv1.store.has(BOT_OAUTH_TOKEN_KEY), true, "bot token remains untouched");
  const status1 = await loadOAuthValidationStatus(env1);
  assert.equal(status1.broadcasterRedemptions.status, "revoked");
  assert.notEqual(status1.bot.status, "revoked");

  // 2. Genuine bot revocation during scheduled validation leaves valid broadcaster token & status intact.
  const kv2 = createTrackedMemoryKv({
    [BOT_OAUTH_TOKEN_KEY]: JSON.stringify({
      access_token: "bot-revoked",
      refresh_token: "bot-revoked-ref",
      expires_at: now - 10_000,
      scope: ["user:read:chat", "user:write:chat", "user:bot"],
      user_id: identity.botId
    }),
    [BROADCASTER_REDEMPTIONS_TOKEN_KEY]: JSON.stringify({
      access_token: "bc-valid",
      refresh_token: "bc-valid-ref",
      expires_at: now + 2 * 3600_000,
      scope: [BROADCASTER_REDEMPTIONS_SCOPE],
      user_id: identity.broadcasterId
    })
  });
  const env2 = makeOAuthEnv({}, {}, { MICHANBOT_TOKENS: kv2 });
  const mixedRun = await runScheduledOAuthValidation(env2, {
    now,
    force: true,
    request: async (url, init) => {
      const u = String(url);
      if (u.endsWith("/oauth2/token")) {
        return Response.json({ status: 400, message: "Invalid refresh token" }, { status: 400 });
      }
      if (u.endsWith("/oauth2/validate") && init?.headers?.Authorization === "OAuth bc-valid") {
        return Response.json({
          client_id: "test-client-id",
          user_id: identity.broadcasterId,
          login: identity.broadcasterLogin,
          scopes: [BROADCASTER_REDEMPTIONS_SCOPE],
          expires_in: 7200
        });
      }
      throw new Error(`unexpected ${u}`);
    }
  });
  assert.equal(mixedRun.checked, true);
  assert.equal(kv2.store.has(BOT_OAUTH_TOKEN_KEY), false, "genuinely revoked bot token deleted");
  assert.equal(kv2.store.has(BROADCASTER_REDEMPTIONS_TOKEN_KEY), true, "valid broadcaster token preserved");
  const status2 = await loadOAuthValidationStatus(env2);
  assert.equal(status2.bot.status, "revoked");
  assert.equal(status2.broadcasterRedemptions.status, "valid");

  // 3. Temporary upstream failures (network error and 502) preserve both bot and broadcaster credentials.
  const kv3 = createTrackedMemoryKv({
    [BOT_OAUTH_TOKEN_KEY]: JSON.stringify({
      access_token: "bot-net-err",
      refresh_token: "bot-net-ref",
      expires_at: now - 10_000,
      user_id: identity.botId
    }),
    [BROADCASTER_REDEMPTIONS_TOKEN_KEY]: JSON.stringify({
      access_token: "bc-net-err",
      refresh_token: "bc-net-ref",
      expires_at: now - 10_000,
      scope: [BROADCASTER_REDEMPTIONS_SCOPE],
      user_id: identity.broadcasterId
    })
  });
  const env3 = makeOAuthEnv({}, {}, { MICHANBOT_TOKENS: kv3 });

  await assert.rejects(
    getBotAccessToken(env3, async () => { throw new Error("ECONNRESET"); }),
    /Twitch token refresh failed/
  );
  await assert.rejects(
    getBroadcasterRedemptionsAccessToken(env3, {
      expectedBroadcasterId: identity.broadcasterId,
      request: async () => new Response("Bad Gateway", { status: 502 })
    }),
    err => err instanceof BroadcasterRedemptionsTokenError && err.reason === "temporary_error"
  );
  assert.equal(kv3.store.has(BOT_OAUTH_TOKEN_KEY), true, "bot token preserved on network error");
  assert.equal(kv3.store.has(BROADCASTER_REDEMPTIONS_TOKEN_KEY), true, "broadcaster token preserved on 502");
  assert.equal(kv3.deletes.length, 0);

  // 4. loadTwitchChannelRewards final 401/403 does NOT delete a concurrently reauthorized broadcaster token.
  const kv4 = createTrackedMemoryKv({
    [BROADCASTER_REDEMPTIONS_TOKEN_KEY]: JSON.stringify({
      access_token: "bc-tok-stale",
      refresh_token: "bc-ref-stale",
      expires_at: now + 3600_000,
      scope: [BROADCASTER_REDEMPTIONS_SCOPE],
      user_id: identity.broadcasterId
    })
  });
  const env4 = makeOAuthEnv({}, {}, { MICHANBOT_TOKENS: kv4 });
  const forbiddenRace = await loadTwitchChannelRewards(env4, {
    request: async () => {
      // Simulate broadcaster reauthorizing with valid scope while the older Helix request returns 403.
      await kv4.put(BROADCASTER_REDEMPTIONS_TOKEN_KEY, JSON.stringify({
        access_token: "bc-reauth-valid-scope",
        refresh_token: "bc-reauth-valid-ref",
        expires_at: now + 14400_000,
        scope: [BROADCASTER_REDEMPTIONS_SCOPE],
        user_id: identity.broadcasterId,
        validated_at: now + 100
      }));
      return Response.json({ status: 403, message: "Missing scope" }, { status: 403 });
    }
  });
  assert.equal(forbiddenRace.status, "error");
  assert.equal(forbiddenRace.tokenStored, true);
  assert.equal(kv4.deletes.length, 0, "must not delete concurrently reauthorized broadcaster token");
  assert.equal(JSON.parse(kv4.store.get(BROADCASTER_REDEMPTIONS_TOKEN_KEY)).access_token, "bc-reauth-valid-scope");
});

test("scheduled bot validation does not clobber concurrent broadcaster reauthorization status", async () => {
  const originalFetch = globalThis.fetch;
  try {
    const alignedNow = Math.floor(Date.now() / (5 * 60_000)) * (5 * 60_000);
    const kv = createTrackedMemoryKv({
      [BOT_OAUTH_TOKEN_KEY]: JSON.stringify({
        access_token: "bot-aligned-tok",
        refresh_token: "bot-aligned-ref",
        expires_at: alignedNow + 2 * 3600_000,
        scope: ["user:read:chat", "user:write:chat", "user:bot"],
        user_id: identity.botId
      }),
      [OAUTH_VALIDATION_STATUS_KEY]: JSON.stringify({
        bot: {
          status: "valid",
          reason: null,
          checkedAt: alignedNow - OAUTH_VALIDATION_INTERVAL_MS - 1000,
          lastValidAt: alignedNow - OAUTH_VALIDATION_INTERVAL_MS - 1000,
          userId: identity.botId
        },
        broadcasterRedemptions: {
          status: "revoked",
          reason: "authorization_revoked",
          checkedAt: alignedNow - 60_000,
          lastValidAt: null,
          userId: identity.broadcasterId
        }
      })
    });
    const env = makeOAuthEnv({}, {}, { MICHANBOT_TOKENS: kv });
    const botAtValidate = createDeferred();
    const allowBotFinish = createDeferred();

    const schedPromise = runScheduledOAuthValidation(env, {
      now: alignedNow,
      request: async () => {
        botAtValidate.resolve();
        await allowBotFinish.promise;
        return Response.json({
          client_id: "test-client-id",
          user_id: identity.botId,
          login: identity.botLogin,
          scopes: ["user:read:chat", "user:write:chat", "user:bot"],
          expires_in: 7200
        });
      }
    });
    await botAtValidate.promise;

    // Broadcaster reauthorizes while bot-only validation is in flight.
    const startRes = await startBroadcasterOAuth(env, new URL(`${ORIGIN}/oauth/broadcaster/start?feature=redemptions`));
    const state = new URL(startRes.headers.get("Location")).searchParams.get("state");
    globalThis.fetch = async url => {
      if (String(url).endsWith("/oauth2/token")) {
        return Response.json({
          access_token: "bc-reauth-parallel",
          refresh_token: "bc-reauth-parallel-ref",
          expires_in: 14400,
          scope: [BROADCASTER_REDEMPTIONS_SCOPE]
        });
      }
      return Response.json({
        client_id: "test-client-id",
        user_id: identity.broadcasterId,
        login: identity.broadcasterLogin,
        scopes: [BROADCASTER_REDEMPTIONS_SCOPE],
        expires_in: 14400
      });
    };
    const finishRes = await finishOAuth(new URL(`${ORIGIN}/oauth/callback?code=c-par&state=${state}`), env);
    assert.equal(finishRes.status, 200);

    allowBotFinish.resolve();
    const runResult = await schedPromise;
    assert.equal(runResult.checked, true);

    const finalStatus = await loadOAuthValidationStatus(env);
    assert.equal(finalStatus.bot.status, "valid");
    assert.equal(finalStatus.bot.checkedAt, alignedNow);
    assert.equal(finalStatus.broadcasterRedemptions.status, "valid", "broadcaster reauth status must not be clobbered by stale scheduled snapshot");
    assert.equal(JSON.parse(kv.store.get(BROADCASTER_REDEMPTIONS_TOKEN_KEY)).access_token, "bc-reauth-parallel");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
