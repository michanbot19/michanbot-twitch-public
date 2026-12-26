#!/usr/bin/env node
/**
 * Create a local `wrangler.jsonc` from `wrangler.example.jsonc` without
 * overwriting an existing configuration file.
 */
import { copyFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function copyConfigTemplate(templatePath, targetPath) {
  if (existsSync(targetPath)) {
    throw new Error(
      `Refusing to overwrite existing ${targetPath}. Edit it directly or delete it first.`
    );
  }
  copyFileSync(templatePath, targetPath);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const template = resolve(repoRoot, "wrangler.example.jsonc");
  const target = resolve(repoRoot, "wrangler.jsonc");
  try {
    copyConfigTemplate(template, target);
    console.log("Created wrangler.jsonc from wrangler.example.jsonc.");
    console.log("Next: replace resource placeholders in wrangler.jsonc (leave the optional TWITCH_* identity/redirect vars commented out for /setup wizard mode), then run 'npm run deploy:check'.");
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
