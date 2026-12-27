# Standing Engineering Guide — `rj-interview`

All contributions to `kawakaze430/rj-interview` follow the exact 100% 4-layer production standard documented in `docs/engineering/verification.md`, `docs/engineering/controls.md`, and `docs/engineering/incidents.md`.

- Reference master trackers using `Part of #1 (<FEATURE_IDs>)` or `Part of #2 (<FEATURE_IDs>)`.
- Never use issue-closing keywords on master tracker issues #1 or #2.
- All PRs must pass `Policy` and `Verification Gate` (`npm run lint`, `npx tsc --noEmit`, `scripts/verify-standalone.py`, JSON test report with 0 failed / 0 skipped, and `scripts/ci/verify-pr-evidence.mjs`).
