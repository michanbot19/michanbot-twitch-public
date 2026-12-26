import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { parseJsonc } from "../scripts/check-fork-config.mjs";

const src = new URL("../src/", import.meta.url);

function listFiles(directory, prefix = "") {
  return readdirSync(directory, { withFileTypes: true })
    .flatMap(entry => entry.isDirectory()
      ? listFiles(new URL(`${entry.name}/`, directory), `${prefix}${entry.name}/`)
      : [`${prefix}${entry.name}`]);
}

test("production source directory contains no JavaScript compatibility shims", () => {
  const sourceFiles = listFiles(src);
  assert.ok(sourceFiles.includes("worker.ts"));
  assert.deepEqual(sourceFiles.filter(path => path.endsWith(".js")), []);
});

test("Wrangler runs the typed Worker entrypoint", () => {
  const candidates = [new URL("../wrangler.example.jsonc", import.meta.url)];
  const localUrl = new URL("../wrangler.jsonc", import.meta.url);
  if (existsSync(localUrl)) candidates.push(localUrl);
  for (const configUrl of candidates) {
    const wrangler = parseJsonc(readFileSync(configUrl, "utf8"));
    assert.equal(wrangler.main, "src/worker.ts");
  }
});
