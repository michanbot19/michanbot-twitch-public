import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { summarizeFindings, formatSummary } from "../scripts/summarize-secret-findings.mjs";

test("Gitleaks report summaries contain only rule IDs and counts, never matched content", () => {
  const mock = [
    { RuleID: "generic-api-key", Secret: "SENSITIVE_TEST_TOKEN_123", Match: "SENSITIVE_TEST_TOKEN_123", File: "private-name.env", Commit: "123" },
    { RuleID: "generic-api-key", Secret: "OTHER_TEST_SECRET", File: "private-file.txt" },
    { RuleID: "github-pat", Secret: "GH_TOKEN_EXAMPLE", File: "private-file.txt" }
  ];
  const summary = formatSummary(summarizeFindings(mock));
  assert.match(summary, /Potential secret findings: 3/);
  assert.match(summary, /generic-api-key: 2/);
  assert.match(summary, /github-pat: 1/);
  assert.doesNotMatch(summary, /SENSITIVE_TEST_TOKEN|OTHER_TEST_SECRET|GH_TOKEN_EXAMPLE|private-name|private-file|Commit/);
});

test("invalid rule names and non-array reports cannot inject output", () => {
  const malicious = "password\nSECRET_CONTENT=example";
  const output = formatSummary(summarizeFindings([{ RuleID: malicious, Secret: "ANOTHER_PRIVATE_VALUE" }]));
  assert.match(output, /unknown-rule: 1/);
  assert.doesNotMatch(output, /SECRET_CONTENT|ANOTHER_PRIVATE_VALUE/);
  assert.throws(() => summarizeFindings({ Secret: "oops" }), /findings array/);
});

test("security scan fetches full history, scans all refs with non-zero coverage, never uploads raw reports, and tests.yml has no redundant scan", () => {
  const text = readFileSync(new URL("../.github/workflows/security-history.yml", import.meta.url), "utf8");
  assert.match(text, /fetch-depth: 0/);
  assert.match(text, /persist-credentials: false/);
  assert.match(text, /--log-opts="--all"/);
  assert.match(text, /--redact=100/);
  assert.match(text, /sha256sum --check --status/);
  assert.match(text, /set \+e -uo pipefail/);
  assert.match(text, /--is-shallow-repository/);
  assert.match(text, /commits\?\\s\+scanned/);
  assert.doesNotMatch(text, /upload-artifact|--no-git/);

  const testsWorkflow = readFileSync(new URL("../.github/workflows/tests.yml", import.meta.url), "utf8");
  assert.doesNotMatch(testsWorkflow, /gitleaks|secret-scan/i);
});
