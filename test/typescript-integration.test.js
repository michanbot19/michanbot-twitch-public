import test from "node:test";
import assert from "node:assert/strict";
import { configKv, identityEnv } from "./support/twitch-identity.js";
import { getBotAccessToken, finishOAuth } from "../src/oauth.ts";
import { runReminderCheck } from "../src/reminders.ts";

test("OAuth refresh keeps existing KV record format and request parameters", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  const writes = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url: String(url), body: options.body });
    return Response.json({
      access_token: "new-token",
      refresh_token: "rotated-refresh",
      expires_in: 3600,
      scope: ["user:bot"]
    });
  };
  try {
    const env = {
      TWITCH_CLIENT_ID: "client",
      TWITCH_CLIENT_SECRET: "secret",
      MICHANBOT_TOKENS: {
        async get() {
          return { access_token: "expired", refresh_token: "old-refresh", expires_at: 1 };
        },
        async put(key, value) { writes.push({ key, value: JSON.parse(value) }); }
      }
    };
    assert.equal(await getBotAccessToken(env), "new-token");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, "https://id.twitch.tv/oauth2/token");
    assert.equal(requests[0].body.get("grant_type"), "refresh_token");
    assert.equal(requests[0].body.get("client_id"), "client");
    assert.equal(requests[0].body.get("refresh_token"), "old-refresh");
    assert.equal(writes.length, 1);
    assert.equal(writes[0].key, "bot_oauth");
    assert.equal(writes[0].value.access_token, "new-token");
    assert.equal(writes[0].value.refresh_token, "rotated-refresh");
    assert.ok(writes[0].value.expires_at > Date.now());
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("OAuth callback rejects invalid state without exchanging credentials", async () => {
  const result = await finishOAuth(
    new URL("https://example.test/oauth/callback?code=any&state=unknown"),
    { MICHANBOT_TOKENS: { async get() { return null; } } }
  );
  assert.equal(result.status, 400);
  assert.match(await result.text(), /Invalid or expired OAuth state/);
});

function reminderEnvironment({ claimed }) {
  const startedAt = new Date(Date.now() - 30 * 60 * 1000 - 1000).toISOString();
  const queries = [];
  const calls = [];
  const env = {
    ...identityEnv,
    TWITCH_CLIENT_ID: "client",
    TWITCH_CONFIG: configKv("Twitch chat only. Respond naturally in verified stream conversations.", null, {
      features: JSON.stringify({ reminders: { enabled: true } })
    }),
    MICHANBOT_TOKENS: {
      async get(key, type) {
        assert.equal(key, "bot_oauth");
        assert.equal(type, "json");
        return { access_token: "cached", expires_at: Date.now() + 3600000 };
      }
    },
    MICHANBOT_BRAIN: {
      async generateText(input) {
        calls.push({ brain: input });
        return { text: "มาพักสายตาและจิบน้ำกันหน่อยนะคะ", model: "test-model" };
      }
    },
    TWITCH_REMINDERS_DB: {
      prepare(sql) {
        const query = { sql, args: [] };
        queries.push(query);
        return {
          bind(...args) { query.args = args; return this; },
          async run() {
            return { meta: { changes: sql.includes("INSERT OR IGNORE") ? (claimed ? 1 : 0) : 1 } };
          },
          async all() { return { results: [] }; }
        };
      }
    }
  };
  const fetchMock = async (url, options) => {
    const u = String(url);
    calls.push({ url: u, options });
    if (u.includes("/helix/streams")) {
      return Response.json({
        data: [{ id: "stream1", user_id: "100000001", type: "live", started_at: startedAt }]
      });
    }
    if (u.includes("/helix/chat/messages")) {
      return Response.json({ data: [{ is_sent: true, message_id: "sent1" }] });
    }
    throw new Error("Unexpected external request");
  };
  return { env, queries, calls, fetchMock };
}

test("due reminder claims slot, calls Brain, rechecks stream and marks D1 sent", async () => {
  const originalFetch = globalThis.fetch;
  const h = reminderEnvironment({ claimed: true });
  globalThis.fetch = h.fetchMock;
  try {
    const result = await runReminderCheck(h.env);
    assert.deepEqual(result, { delivered: true, slot: 1 });
    assert.equal(h.calls.filter(x => x.url?.includes("/helix/streams")).length, 2);
    assert.equal(h.calls.filter(x => x.url?.includes("/helix/chat/messages")).length, 1);
    assert.equal(h.calls.filter(x => x.brain).length, 1);
    assert.equal(h.calls.find(x => x.brain).brain.language, "English");
    assert.match(h.calls.find(x => x.brain).brain.platformInstructions, /Twitch reports the stream is live/);
    const claims = h.queries.filter(x => x.sql.includes("INSERT OR IGNORE"));
    assert.equal(claims.length, 1);
    assert.deepEqual(claims[0].args.slice(0, 2), ["stream1", 1]);
    const update = h.queries.find(x => x.sql.includes("UPDATE twitch_break_reminders"));
    assert.equal(update.args[0], "sent");
    assert.equal(update.args[3], "stream1");
    assert.equal(update.args[4], 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("already claimed reminder does not call Brain or send another message", async () => {
  const originalFetch = globalThis.fetch;
  const h = reminderEnvironment({ claimed: false });
  globalThis.fetch = h.fetchMock;
  try {
    assert.deepEqual(await runReminderCheck(h.env), { skipped: true, reason: "already_claimed" });
    assert.equal(h.calls.filter(x => x.brain).length, 0);
    assert.equal(h.calls.filter(x => x.url?.includes("/helix/chat/messages")).length, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
