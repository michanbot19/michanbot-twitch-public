#!/usr/bin/env node
/**
 * Summarize a private Gitleaks JSON report without printing matches,
 * source lines, file paths or commit authors. Raw reports may contain
 * live credentials and must never be committed or uploaded as CI artifacts.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

export function summarizeFindings(findings) {
  if (!Array.isArray(findings)) throw new Error("Expected a Gitleaks findings array");
  const counts = new Map();
  for (const finding of findings) {
    const raw = finding && typeof finding === "object" ? finding.RuleID : "";
    const ruleId = typeof raw === "string" && /^[a-z][a-z0-9_-]{0,79}$/i.test(raw) ? raw : "unknown-rule";
    counts.set(ruleId, (counts.get(ruleId) || 0) + 1);
  }
  return {
    count: findings.length,
    rules: [...counts].sort(([a], [b]) => a.localeCompare(b))
  };
}

export function formatSummary(summary) {
  const lines = [`Potential secret findings: ${summary.count}`];
  for (const [id, count] of summary.rules) {
    lines.push(`  - ${id}: ${count}`);
  }
  lines.push("No secret values, source lines, author identities or file paths are displayed.");
  return lines.join("\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3) {
    console.error("Usage: node scripts/summarize-secret-findings.mjs PRIVATE_GITLEAKS_REPORT.json");
    process.exitCode = 2;
  } else {
    try {
      const findings = JSON.parse(readFileSync(process.argv[2], "utf8"));
      console.log(formatSummary(summarizeFindings(findings)));
    } catch {
      // Never include an untrusted JSON parse error: it could echo credential contents.
      console.error("Unable to read the private Gitleaks JSON report. Keep it local and inspect it securely.");
      process.exitCode = 2;
    }
  }
}
