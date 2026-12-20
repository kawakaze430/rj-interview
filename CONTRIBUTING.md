# Contributing to `rj-interview`

## Pull Request Requirements

1. Reference roadmap tracker issues using `Part of #1 (R04-Fxx)` or `Part of #2 (R04-Fxx)` — never use `Closes #1/#2` or `Fixes #1/#2`.
2. Ensure all 4 production layers are complete for every implemented feature (see `docs/engineering/verification.md`).
3. Run all verification commands cleanly before opening a PR:
   - `npm run lint` (0 errors, 0 warnings)
   - `npx tsc --noEmit` (0 errors)
   - `python3 scripts/verify-standalone.py`
   - `node scripts/ci/run-node-tests-json.mjs --out reports/test-report.json`
   - `node scripts/ci/verify-pr-evidence.mjs --test-report reports/test-report.json`
4. Never commit secrets, hardcoded signing keys, machine-specific paths, or skipped tests.
