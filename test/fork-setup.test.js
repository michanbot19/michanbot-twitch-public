import test from "node:test";
import assert from "node:assert/strict";
import {
  readFileSync, existsSync, mkdtempSync, rmSync, writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyForkTemplate } from "../scripts/setup-fork.mjs";
import { validateForkConfig, readForkConfig, parseJsonc } from "../scripts/check-fork-config.mjs";
import { copyConfigTemplate } from "../scripts/setup.mjs";
import { checkWranglerConfig } from "../scripts/check-config.mjs";

const read = path => parseJsonc(readFileSync(new URL(path, import.meta.url), "utf8"));
const prodUrl = new URL("../wrangler.jsonc", import.meta.url);
const prod = existsSync(prodUrl) ? parseJsonc(readFileSync(prodUrl, "utf8")) : null;
const example = read("../wrangler.example.jsonc");

function validFork() {
  const c = JSON.parse(JSON.stringify(example));
  c.name = "other-twitch-worker";
  c.services[0].service = "other-brain-worker";
  c.queues.producers[0].queue = "other-reply-queue";
  c.queues.consumers[0].queue = "other-reply-queue";
  c.kv_namespaces[0].id = "a".repeat(32);
  c.kv_namespaces[1].id = "b".repeat(32);
  c.d1_databases[0].database_id = "11111111-2222-4333-8444-555555555555";
  c.vars.TWITCH_BROADCASTER_ID = "1234567";
  c.vars.TWITCH_BROADCASTER_LOGIN = "otherchannel";
  c.vars.TWITCH_BOT_ID = "7654321";
  c.vars.TWITCH_BOT_LOGIN = "otherbot";
  c.vars.TWITCH_REDIRECT_URI = "https://other-twitch-worker.example.workers.dev/oauth/callback";
  return c;
}

test("fork template keeps the production binding contract but no production resource identities", () => {
  assert.equal(example.main, "src/worker.ts");
  assert.deepEqual(example.triggers, { crons: ["* * * * *", "0 0 * * *"] });
  assert.equal(example.observability.redact_query_string, true);
  assert.equal(example.queues.producers[0].binding, "REPLY_QUEUE");
  assert.equal(example.queues.consumers[0].queue, example.queues.producers[0].queue);
  assert.equal(example.services[0].binding, "BRAIN_SERVICE");
  assert.equal(example.kv_namespaces[0].binding, "TWITCH_TOKENS");
  assert.equal(example.kv_namespaces[1].binding, "TWITCH_CONFIG");
  assert.equal(example.d1_databases[0].binding, "TWITCH_REMINDERS_DB");
  assert.equal(example.vars.MODULE_DELIVERY, "twitch-api");
  assert.equal(example.vars.MODULE_REMINDERS, "native");
  if (prod) {
    assert.equal(example.main, prod.main);
    assert.deepEqual(example.triggers, prod.triggers);
    const serialized = JSON.stringify(example);
    for (const value of [
      prod.name, prod.kv_namespaces?.[0]?.id, prod.kv_namespaces?.[1]?.id, prod.d1_databases?.[0]?.database_id,
      prod.queues?.producers?.[0]?.queue, prod.services?.[0]?.service,
      prod.vars?.TWITCH_BROADCASTER_ID, prod.vars?.TWITCH_BROADCASTER_LOGIN,
      prod.vars?.TWITCH_BOT_ID, prod.vars?.TWITCH_BOT_LOGIN, prod.vars?.TWITCH_REDIRECT_URI
    ].filter(v =>
      typeof v === "string" &&
      v.trim() &&
      !/^(?:replace|your[-_])/i.test(v.trim()) &&
      !/(?:^|\/\/|\.)your-|replace[-_]/i.test(v.trim())
    )) {
      assert.ok(!serialized.includes(value), "template must not contain existing deployment identity");
    }
  }
});

test("template is intentionally not deployable until the user supplies required resources, and omits optional /setup identity vars by default", () => {
  assert.equal(example.vars.TWITCH_BROADCASTER_ID, undefined);
  assert.equal(example.vars.TWITCH_BROADCASTER_LOGIN, undefined);
  assert.equal(example.vars.TWITCH_BOT_ID, undefined);
  assert.equal(example.vars.TWITCH_BOT_LOGIN, undefined);
  assert.equal(example.vars.TWITCH_REDIRECT_URI, undefined);

  const errors = validateForkConfig(example);
  assert.ok(errors.length >= 6);
  assert.ok(errors.some(x => x.includes("KV namespace ID")));
  assert.ok(errors.some(x => x.includes("D1 database UUID")));
  assert.ok(errors.some(x => x.includes("BRAIN_SERVICE")));
  assert.ok(errors.some(x => x.includes("REPLY_QUEUE")));

  // Replacing only the required Cloudflare resources produces a valid /setup wizard config.
  const wizardFromTemplate = JSON.parse(JSON.stringify(example));
  wizardFromTemplate.name = "other-twitch-worker";
  wizardFromTemplate.services[0].service = "other-brain-worker";
  wizardFromTemplate.queues.producers[0].queue = "other-reply-queue";
  wizardFromTemplate.queues.consumers[0].queue = "other-reply-queue";
  wizardFromTemplate.kv_namespaces[0].id = "a".repeat(32);
  wizardFromTemplate.kv_namespaces[1].id = "b".repeat(32);
  wizardFromTemplate.d1_databases[0].database_id = "11111111-2222-4333-8444-555555555555";
  assert.deepEqual(validateForkConfig(wizardFromTemplate), []);

  // Legacy binding names without queues.consumers also pass for zero-downtime migration.
  const legacyConfig = JSON.parse(JSON.stringify(wizardFromTemplate));
  legacyConfig.services[0].binding = "MICHANBOT_BRAIN";
  legacyConfig.queues.producers[0].binding = "MICHANBOT_QUEUE";
  delete legacyConfig.queues.consumers;
  legacyConfig.kv_namespaces[0].binding = "MICHANBOT_TOKENS";
  assert.deepEqual(validateForkConfig(legacyConfig), []);

  // Placeholder or partial identity vars remain rejected when uncommented/configured.
  const withPlaceholders = JSON.parse(JSON.stringify(wizardFromTemplate));
  withPlaceholders.vars.TWITCH_BROADCASTER_ID = "REPLACE_WITH_BROADCASTER_NUMERIC_ID";
  withPlaceholders.vars.TWITCH_BROADCASTER_LOGIN = "replace_with_channel_login";
  withPlaceholders.vars.TWITCH_BOT_ID = "REPLACE_WITH_BOT_NUMERIC_ID";
  withPlaceholders.vars.TWITCH_BOT_LOGIN = "replace_with_bot_login";
  withPlaceholders.vars.TWITCH_REDIRECT_URI = "https://your-twitch-worker.your-subdomain.workers.dev/oauth/callback";
  const placeholderErrors = validateForkConfig(withPlaceholders);
  assert.ok(placeholderErrors.some(x => x.includes("TWITCH_BROADCASTER_ID")));
  assert.ok(placeholderErrors.some(x => x.includes("TWITCH_BOT_LOGIN")));
  assert.ok(placeholderErrors.some(x => x.includes("TWITCH_REDIRECT_URI")));

  const partialIdentity = JSON.parse(JSON.stringify(wizardFromTemplate));
  partialIdentity.vars.TWITCH_BOT_LOGIN = "otherbot";
  assert.ok(validateForkConfig(partialIdentity).some(x => x.includes("TWITCH_BROADCASTER_ID")));
});

test("valid independent fork passes preflight without contacting Cloudflare", () => {
  assert.deepEqual(validateForkConfig(validFork()), []);
});

test("fork preflight rejects reused production resources, mismatched consumer queue, unsafe OAuth config or secret vars", () => {
  const cases = [
    c => { c.vars.TWITCH_BROADCASTER_ID = "REPLACE_ME"; },
    c => { c.vars.TWITCH_BOT_LOGIN = "NOT_LOWERCASE"; },
    c => { c.vars.TWITCH_REDIRECT_URI = "http://localhost/oauth/callback"; },
    c => { c.vars.TWITCH_CLIENT_SECRET = "unsafe"; },
    c => { c.observability.redact_query_string = false; },
    c => { c.triggers.crons.pop(); },
    c => { c.queues.consumers[0].queue = "different-queue-name"; }
  ];
  if (prod) {
    cases.unshift(
      c => { c.name = prod.name; },
      c => { c.kv_namespaces[0].id = prod.kv_namespaces[0].id; },
      c => { c.d1_databases[0].database_id = prod.d1_databases[0].database_id; },
      c => { c.queues.producers[0].queue = prod.queues.producers[0].queue; c.queues.consumers[0].queue = prod.queues.producers[0].queue; },
      c => { c.services[0].service = prod.services[0].service; }
    );
  }
  for (const change of cases) {
    const c = validFork();
    change(c);
    assert.notDeepEqual(validateForkConfig(c), []);
  }
});

test("setup copies a separate file only once and does not overwrite changes", () => {
  const dir = mkdtempSync(join(tmpdir(), "michanbot-fork-test-"));
  const dest = join(dir, "wrangler.fork.jsonc");
  try {
    const template = new URL("../wrangler.example.jsonc", import.meta.url);
    copyForkTemplate(template, dest);
    assert.equal(existsSync(dest), true);
    assert.deepEqual(parseJsonc(readFileSync(dest, "utf8")), example);
    assert.throws(() => copyForkTemplate(template, dest), /already exists/);
    assert.deepEqual(parseJsonc(readFileSync(dest, "utf8")), example);
    if (prod) {
      assert.deepEqual(read("../wrangler.jsonc"), prod);
    }
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("fork-local config supports JSONC comments, omitted service environment, /setup KV identity omission, and REMINDER_LANGUAGE validation", () => {
  const ignored = readFileSync(new URL("../.gitignore", import.meta.url), "utf8");
  assert.match(ignored, /^wrangler\.fork\.jsonc$/m);
  assert.match(ignored, /^\.dev\.vars\*$/m);
  assert.match(ignored, /^\.env\*$/m);
  assert.match(ignored, /^\/worker-configuration\.d\.ts$/m);
  assert.match(ignored, /^twitch-instructions\.txt$/m);
  assert.match(ignored, /^\/gitleaks-report\.\*$/m);
  assert.match(ignored, /^\*\.sqlite$/m);
  if (!prod) {
    assert.match(ignored, /^\/?wrangler\.jsonc$/m);
  }
  assert.throws(() => readForkConfig("/missing/fork/config.jsonc"), /run npm run setup:fork/);
  const scripts = read("../package.json").scripts;
  assert.equal(scripts.setup, "node scripts/setup.mjs");
  assert.match(scripts["deploy:check"], /check-config\.mjs.*--config wrangler\.jsonc/);
  assert.match(scripts.deploy, /check-config\.mjs.*--config wrangler\.jsonc/);
  assert.match(scripts["dry-run:fork"], /check:fork.*--config wrangler.fork.jsonc/);
  assert.match(scripts["deploy:fork"], /check:fork.*--config wrangler.fork.jsonc/);

  const setupOnlyFork = validFork();
  delete setupOnlyFork.services[0].environment;
  delete setupOnlyFork.vars.TWITCH_BROADCASTER_ID;
  delete setupOnlyFork.vars.TWITCH_BROADCASTER_LOGIN;
  delete setupOnlyFork.vars.TWITCH_BOT_ID;
  delete setupOnlyFork.vars.TWITCH_BOT_LOGIN;
  delete setupOnlyFork.vars.TWITCH_REDIRECT_URI;
  assert.deepEqual(validateForkConfig(setupOnlyFork), []);

  const badLang = validFork();
  badLang.vars.REMINDER_LANGUAGE = "Spanish";
  assert.ok(validateForkConfig(badLang).some(e => e.includes("REMINDER_LANGUAGE")));

  const dir = mkdtempSync(join(tmpdir(), "michanbot-jsonc-test-"));
  const file = join(dir, "wrangler.fork.jsonc");
  try {
    const withComments = `// Top comment\n${JSON.stringify(validFork(), null, 2).replace('"English"\n', '"English",\n  /* trailing comment */\n')}`;
    writeFileSync(file, withComments);
    assert.deepEqual(validateForkConfig(readForkConfig(file)), []);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("standardized setup.mjs and check-config.mjs work independently without overwriting existing wrangler.jsonc", () => {
  const dir = mkdtempSync(join(tmpdir(), "michanbot-std-setup-test-"));
  const dest = join(dir, "wrangler.jsonc");
  const template = new URL("../wrangler.example.jsonc", import.meta.url);
  try {
    assert.equal(checkWranglerConfig(dest).ok, false);
    copyConfigTemplate(template, dest);
    assert.equal(existsSync(dest), true);
    assert.throws(() => copyConfigTemplate(template, dest), /Refusing to overwrite/);
    // Unmodified template must fail validation because of placeholders.
    const templateResult = checkWranglerConfig(dest);
    assert.equal(templateResult.ok, false);
    assert.ok(templateResult.errors.length >= 4);

    // Valid config passes checkWranglerConfig offline (including wizard mode omitting identity vars).
    const wizardConfig = validFork();
    delete wizardConfig.vars.TWITCH_BROADCASTER_ID;
    delete wizardConfig.vars.TWITCH_BROADCASTER_LOGIN;
    delete wizardConfig.vars.TWITCH_BOT_ID;
    delete wizardConfig.vars.TWITCH_BOT_LOGIN;
    delete wizardConfig.vars.TWITCH_REDIRECT_URI;
    writeFileSync(dest, `${JSON.stringify(wizardConfig, null, 2)}\n`);
    assert.deepEqual(checkWranglerConfig(dest), { ok: true, errors: [] });
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
