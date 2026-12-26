import test from "node:test";
import assert from "node:assert/strict";
import { identityEnv } from "./support/twitch-identity.js";
import { existsSync, readFileSync } from "node:fs";
import { parseJsonc } from "../scripts/check-fork-config.mjs";
import { requireConfiguredString, requireBindingMethod } from "../src/config/validation.ts";
import { describeTwitchModuleConfiguration } from "../src/modules/status.ts";
import { createTwitchModules } from "../src/modules/runtime.ts";
import { startOAuth, finishOAuth, getBotAccessToken } from "../src/oauth.ts";
import { handleTwitchWebhook } from "../src/eventsub.ts";

const configured = { MODULE_DELIVERY: "twitch-api", MODULE_REMINDERS: "native" };
const handlers = {
  async deliver() { return { delivered: true, duplicate: false }; },
  async checkReminder() {}
};

test("Wrangler redacts request query strings from persisted observability", () => {
  const candidates = [new URL("../wrangler.example.jsonc", import.meta.url)];
  const localUrl = new URL("../wrangler.jsonc", import.meta.url);
  if (existsSync(localUrl)) candidates.push(localUrl);
  for (const configUrl of candidates) {
    const config = parseJsonc(readFileSync(configUrl, "utf8"));
    assert.equal(config.observability.redact_query_string, true);
    assert.equal(config.main, "src/worker.ts");
    assert.equal(config.vars.MODULE_DELIVERY, "twitch-api");
    assert.ok(config.vars.MODULE_REMINDERS === "native" || config.vars.MODULE_REMINDERS === "disabled");
  }
});

test("module selectors never silently default when missing or blank", () => {
  assert.throws(() => createTwitchModules({}, handlers), error =>
    error.message.includes("MODULE_DELIVERY is missing or empty") &&
    error.message.includes("wrangler.jsonc")
  );
  assert.throws(() => createTwitchModules({ MODULE_DELIVERY: "twitch-api" }, handlers),
    /MODULE_REMINDERS is missing or empty/);
  assert.throws(() => createTwitchModules({
    MODULE_DELIVERY: "twitch-api", MODULE_REMINDERS: ""
  }, handlers), /MODULE_REMINDERS is missing or empty/);
  assert.equal(createTwitchModules({ ...configured, MODULE_REMINDERS: "disabled" }, handlers).reminders, null);
  assert.ok(createTwitchModules(configured, handlers).reminders);
});

test("configuration status exposes only module selections and validity, never secrets", () => {
  assert.deepEqual(describeTwitchModuleConfiguration({}), {
    modules: {
      delivery: { configured: "missing", valid: false },
      reminders: { configured: "missing", valid: false }
    },
    configurationValid: false
  });
  assert.deepEqual(describeTwitchModuleConfiguration(configured), {
    modules: {
      delivery: { configured: "twitch-api", valid: true },
      reminders: { configured: "native", valid: true }
    },
    configurationValid: true
  });
  const status = describeTwitchModuleConfiguration({
    ...configured, TWITCH_CLIENT_SECRET: "do-not-show",
    TWITCH_EVENTSUB_SECRET: "also-secret"
  });
  assert.ok(!JSON.stringify(status).includes("do-not-show"));
  assert.ok(!JSON.stringify(status).includes("also-secret"));
  assert.equal(describeTwitchModuleConfiguration({
    ...configured, MODULE_REMINDERS: "disabled"
  }).configurationValid, true);
  assert.equal(describeTwitchModuleConfiguration({
    ...configured, MODULE_DELIVERY: "wrong"
  }).configurationValid, false);
});

test("missing secrets produce actionable, value-free setup instructions", () => {
  assert.throws(() => requireConfiguredString(undefined, "TWITCH_CLIENT_SECRET"), error =>
    error.message.includes("npx wrangler secret put TWITCH_CLIENT_SECRET")
    && !error.message.includes("undefined"));
  assert.throws(() => requireConfiguredString("  ", "TWITCH_EVENTSUB_SECRET"),
    /TWITCH_EVENTSUB_SECRET is missing or empty/);
  assert.throws(() => requireConfiguredString("", "TWITCH_REDIRECT_URI"),
    /vars.TWITCH_REDIRECT_URI in wrangler.jsonc/);
  assert.equal(requireConfiguredString("sample", "TWITCH_CLIENT_ID"), "sample");
});

test("OAuth start validates configuration before touching KV or issuing redirect", async () => {
  const kv = { async put() { throw new Error("should not write state"); } };
  await assert.rejects(startOAuth({ ...identityEnv, TWITCH_REDIRECT_URI: "https://example.test/oauth/callback", MICHANBOT_TOKENS: kv }),
    /TWITCH_CLIENT_ID is missing or empty/);
  await assert.rejects(startOAuth({ ...identityEnv, TWITCH_CLIENT_ID: "client", MICHANBOT_TOKENS: kv }),
    /TWITCH_REDIRECT_URI is missing or empty/);
  await assert.rejects(startOAuth({ ...identityEnv, TWITCH_CLIENT_ID: "client", TWITCH_REDIRECT_URI: "https://example.test/oauth/callback" }),
    /MICHANBOT_TOKENS binding is missing or invalid/);
});

test("OAuth callback preserves a valid one-time state if required credentials are absent", async () => {
  const writes = [];
  const env = {
    ...identityEnv,
    TWITCH_CLIENT_ID: "client",
    TWITCH_REDIRECT_URI: "https://example.test/oauth/callback",
    MICHANBOT_TOKENS: {
      async get() { return "1"; },
      async delete() { writes.push("deleted"); },
      async put() { writes.push("put"); }
    }
  };
  await assert.rejects(
    finishOAuth(new URL("https://example.test/oauth/callback?state=one-time&code=abc"), env),
    /TWITCH_CLIENT_SECRET is missing or empty/
  );
  assert.deepEqual(writes, []);
});

test("cached OAuth token needs no refresh secret but expired token fails before fetch", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("should not contact Twitch"); };
  try {
    const cached = { MICHANBOT_TOKENS: { async get() {
      return { access_token: "cached", expires_at: Date.now() + 3600000 };
    } } };
    assert.equal(await getBotAccessToken(cached), "cached");
    const expired = { TWITCH_CLIENT_ID: "client", MICHANBOT_TOKENS: { async get() {
      return { access_token: "old", refresh_token: "refresh", expires_at: 1 };
    } } };
    await assert.rejects(getBotAccessToken(expired), /TWITCH_CLIENT_SECRET is missing or empty/);
  } finally {
    globalThis.fetch = original;
  }
});

test("EventSub health GET remains accessible without a secret, POST fails with setup guidance", async () => {
  assert.equal((await handleTwitchWebhook(new Request("https://example.test/twitch"), {})).status, 200);
  await assert.rejects(
    handleTwitchWebhook(new Request("https://example.test/twitch", {
      method: "POST", body: "{}"
    }), {}),
    /TWITCH_EVENTSUB_SECRET is missing or empty/
  );
});

test("missing KV and Queue bindings fail with concrete Wrangler sections", () => {
  assert.throws(() => requireBindingMethod(undefined, "MICHANBOT_TOKENS", "get", "kv_namespaces"),
    /MICHANBOT_TOKENS.*kv_namespaces/);
  assert.throws(() => requireBindingMethod({}, "MICHANBOT_QUEUE", "send", "queues.producers"),
    /MICHANBOT_QUEUE.*queues.producers/);
});
