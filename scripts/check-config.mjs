#!/usr/bin/env node
/**
 * Validate `wrangler.jsonc` before local deploy/dry-run without relying on any
 * separate private production configuration file.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseJsonc, validateForkConfig } from "./check-fork-config.mjs";

export function checkWranglerConfig(configPath) {
  let config;
  try {
    config = parseJsonc(readFileSync(configPath, "utf8"));
  } catch {
    return {
      ok: false,
      errors: [
        "Missing or invalid wrangler.jsonc. Run 'npm run setup' to copy wrangler.example.jsonc and fill in your Cloudflare resources."
      ]
    };
  }
  const errors = validateForkConfig(config, { checkProductionCollision: false });
  return { ok: errors.length === 0, errors };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const configPath = resolve(repoRoot, "wrangler.jsonc");
  const result = checkWranglerConfig(configPath);
  if (!result.ok) {
    console.error("Wrangler config not ready:\n" + result.errors.map(x => `- ${x}`).join("\n"));
    process.exitCode = 1;
  } else {
    console.log("wrangler.jsonc validation passed (syntax and resource references checked offline).");
  }
}
