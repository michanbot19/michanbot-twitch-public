#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

if ! command -v gitleaks >/dev/null 2>&1; then
  echo "gitleaks is required to audit full Git history." >&2
  echo "Install it (macOS: brew install gitleaks), then rerun 'npm run security:history'." >&2
  exit 127
fi

if [[ "$(git rev-parse --is-shallow-repository)" == "true" ]]; then
  echo "Cannot verify complete history from a shallow clone." >&2
  echo "Run 'git fetch --unshallow --tags' and rerun this scan." >&2
  exit 1
fi

echo "Running read-only Gitleaks scan across all locally available Git refs."
echo "This scan can flag false positives; investigate each finding before publication."
gitleaks git --redact --log-opts="--all" .
