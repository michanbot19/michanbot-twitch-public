import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const PATH = fileURLToPath(new URL("../wrangler.fork.jsonc", import.meta.url));
const PROD_URL = new URL("../wrangler.jsonc", import.meta.url);

/** Strip JSONC comments and trailing commas while preserving string literals. */
export function parseJsonc(raw) {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < raw.length && raw[i] !== "\n") i += 1;
      if (i < raw.length) out += "\n";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i += 1;
      i += 1;
      continue;
    }
    out += ch;
  }
  const withoutTrailingCommas = out.replace(/,\s*([}\]])/g, "$1");
  return JSON.parse(withoutTrailingCommas);
}

const PRODUCTION = existsSync(PROD_URL) ? parseJsonc(readFileSync(PROD_URL, "utf8")) : null;

const isObject = value => value && typeof value === "object" && !Array.isArray(value);
const validName = value =>
  typeof value === "string" && /^[a-z0-9][a-z0-9_-]{2,62}$/.test(value) &&
  !/^(?:your-|replace|example)/i.test(value);

const ALLOWED_REMINDER_LANGUAGES = new Set(["English", "Thai", "Japanese"]);

export function validateForkConfig(config, { checkProductionCollision = true } = {}) {
  const errors = [];
  const add = (valid, message) => { if (!valid) errors.push(message); };
  if (!isObject(config)) return ["Wrangler config must be a JSON object."];
  const vars = isObject(config.vars) ? config.vars : {};
  const prod = checkProductionCollision ? PRODUCTION : null;

  add(validName(config.name) && (!prod || config.name !== prod.name),
    "name: choose a valid Worker name (no placeholders, and distinct from production for isolated forks).");
  add(config.main === "src/worker.ts", "main must remain src/worker.ts.");
  add(config.observability?.redact_query_string === true,
    "observability.redact_query_string must be true.");

  const identityKeys = [
    "TWITCH_BROADCASTER_ID",
    "TWITCH_BROADCASTER_LOGIN",
    "TWITCH_BOT_ID",
    "TWITCH_BOT_LOGIN"
  ];
  const allIdentityOmitted = identityKeys.every(k => vars[k] === undefined || vars[k] === "");
  if (!allIdentityOmitted) {
    const numeric = /^[1-9][0-9]*$/;
    const login = /^[a-z0-9_]{1,25}$/;
    for (const name of ["TWITCH_BROADCASTER_ID", "TWITCH_BOT_ID"]) {
      add(typeof vars[name] === "string" && numeric.test(vars[name]),
        `vars.${name}: enter a numeric Twitch user ID (or omit all four TWITCH_* identity vars to configure accounts via /setup).`);
    }
    for (const name of ["TWITCH_BROADCASTER_LOGIN", "TWITCH_BOT_LOGIN"]) {
      add(typeof vars[name] === "string" && login.test(vars[name]) && !vars[name].startsWith("replace_"),
        `vars.${name}: enter a lowercase Twitch login (or omit all four TWITCH_* identity vars to configure accounts via /setup).`);
    }
    add(vars.TWITCH_BROADCASTER_ID !== vars.TWITCH_BOT_ID &&
        vars.TWITCH_BROADCASTER_LOGIN !== vars.TWITCH_BOT_LOGIN,
      "Broadcaster and bot must be separate Twitch accounts.");
  }

  add(vars.MODULE_DELIVERY === "twitch-api",
    "vars.MODULE_DELIVERY must be twitch-api.");
  add(vars.MODULE_REMINDERS === "native" || vars.MODULE_REMINDERS === "disabled",
    "vars.MODULE_REMINDERS must be native or disabled.");
  add(vars.MODULE_EMOTES === undefined || vars.MODULE_EMOTES === "kv" || vars.MODULE_EMOTES === "disabled",
    "vars.MODULE_EMOTES must be kv or disabled when configured.");
  add(vars.MODULE_REDEMPTIONS === undefined || vars.MODULE_REDEMPTIONS === "kv" || vars.MODULE_REDEMPTIONS === "disabled",
    "vars.MODULE_REDEMPTIONS must be kv or disabled when configured.");
  add(vars.REMINDER_LANGUAGE === undefined || ALLOWED_REMINDER_LANGUAGES.has(vars.REMINDER_LANGUAGE),
    'vars.REMINDER_LANGUAGE must be "English", "Thai", or "Japanese" when configured.');

  if (vars.TWITCH_REDIRECT_URI !== undefined && vars.TWITCH_REDIRECT_URI !== "") {
    let redirect;
    try { redirect = new URL(vars.TWITCH_REDIRECT_URI); } catch {}
    add(redirect?.protocol === "https:" &&
        redirect?.pathname === "/oauth/callback" &&
        !redirect.hostname.includes("your-") &&
        (!prod || redirect.toString() !== prod.vars?.TWITCH_REDIRECT_URI) &&
        !redirect.search && !redirect.hash,
      "vars.TWITCH_REDIRECT_URI must be your exact public HTTPS /oauth/callback URL (or omit it to auto-detect from your deployed Worker URL in /setup).");
  }

  for (const secret of [
    "TWITCH_CLIENT_ID", "TWITCH_CLIENT_SECRET",
    "TWITCH_EVENTSUB_SECRET", "SETUP_TOKEN", "ADMIN_TOKEN"
  ]) {
    add(!Object.hasOwn(vars, secret),
      `Do not put ${secret} in vars; use 'npx wrangler secret put ${secret}'.`);
  }

  const kv = config.kv_namespaces?.find?.(
    x => x.binding === "TWITCH_TOKENS" || x.binding === "MICHANBOT_TOKENS"
  );
  const prodTokensKv = prod?.kv_namespaces?.find?.(
    x => x.binding === "TWITCH_TOKENS" || x.binding === "MICHANBOT_TOKENS"
  );
  add(typeof kv?.id === "string" && /^[a-f0-9]{32}$/i.test(kv.id) &&
    (!prod || (kv.id !== prodTokensKv?.id && !prod.kv_namespaces?.some(x => x.id === kv.id))),
    "kv_namespaces TWITCH_TOKENS (or legacy MICHANBOT_TOKENS) needs your own 32-character KV namespace ID.");

  const configKv = config.kv_namespaces?.find?.(x => x.binding === "TWITCH_CONFIG");
  add(typeof configKv?.id === "string" && /^[a-f0-9]{32}$/i.test(configKv.id) &&
    (!prod || !prod.kv_namespaces?.some(x => x.id === configKv.id)),
    "kv_namespaces TWITCH_CONFIG needs your own 32-character KV namespace ID (create one with 'npx wrangler kv namespace create TWITCH_CONFIG').");

  const d1 = config.d1_databases?.find?.(x => x.binding === "TWITCH_REMINDERS_DB");
  add(typeof d1?.database_id === "string" &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(d1.database_id) &&
    (!prod || d1.database_id !== prod.d1_databases?.[0]?.database_id),
    "d1_databases TWITCH_REMINDERS_DB needs your own D1 database UUID.");

  const queue = config.queues?.producers?.find?.(
    x => x.binding === "REPLY_QUEUE" || x.binding === "MICHANBOT_QUEUE"
  );
  const prodQueueName = prod?.queues?.producers?.[0]?.queue;
  add(validName(queue?.queue) && (!prod || queue.queue !== prodQueueName),
    "queues.producers REPLY_QUEUE (or legacy MICHANBOT_QUEUE) must reference your own Cloudflare Queue.");

  const consumers = config.queues?.consumers;
  if (consumers !== undefined) {
    const consumer = Array.isArray(consumers) ? consumers[0] : null;
    add(
      validName(consumer?.queue) &&
      (!validName(queue?.queue) || consumer.queue === queue.queue) &&
      (!prod || consumer.queue !== prodQueueName),
      "queues.consumers[0].queue must match your REPLY_QUEUE producer queue name (no placeholders)."
    );
  }

  const brain = config.services?.find?.(
    x => x.binding === "BRAIN_SERVICE" || x.binding === "MICHANBOT_BRAIN"
  );
  add(validName(brain?.service) && (!prod || brain.service !== prod.services?.[0]?.service),
    "services BRAIN_SERVICE (or legacy MICHANBOT_BRAIN) must reference your own deployed Brain Worker.");
  if (brain?.environment !== undefined) {
    add(typeof brain.environment === "string" && brain.environment.length > 0,
      "services BRAIN_SERVICE environment must be a non-empty string when specified.");
  }

  add(JSON.stringify(config.triggers?.crons) === JSON.stringify(["* * * * *", "0 0 * * *"]),
    "Keep both Cron Triggers: minute reminders and daily D1 retention.");

  return errors;
}

export function readForkConfig(path = PATH) {
  let config;
  try {
    config = parseJsonc(readFileSync(path, "utf8"));
  } catch {
    throw new Error("Missing or invalid wrangler.fork.jsonc. First run npm run setup:fork and edit the generated file.");
  }
  return config;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const errors = validateForkConfig(readForkConfig());
    if (errors.length > 0) {
      console.error("Fork config not ready:\n" + errors.map(x => `- ${x}`).join("\n"));
      process.exitCode = 1;
    } else {
      console.log("Fork configuration is complete. This validates syntax and resource references, not Cloudflare resource existence or Twitch authorization.");
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Fork config check failed.");
    process.exitCode = 1;
  }
}
