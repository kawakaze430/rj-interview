#!/usr/bin/env bash
set -euo pipefail

REPO="${1:-kawakaze430/rj-interview}"
gh issue create \
  --repo "${REPO}" \
  --title "Standing Engineering Guide & Verification Gate" \
  --body-file ci/standing-guide-issue.md
echo "Created standing engineering guide issue in ${REPO}."
