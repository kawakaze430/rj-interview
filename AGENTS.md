<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Engineering Standards & Verification Gate (`rj-interview`)

- Follow `docs/engineering/verification.md`, `docs/engineering/controls.md`, and `docs/engineering/incidents.md`.
- Every feature must ship all 4 production layers: PostgreSQL/Supabase migration + live Supabase repository (zero in-memory Map adapters in `src/app/api/**`), real `node:crypto` + resilience/circuit-breaker/rate-limit/idempotency domain engine, fail-closed server-side auth (`src/lib/server-auth-guard.ts`) + dedicated Zod-validated App Router route(s) with `Cache-Control: no-store`, and mounted interactive CRUD UI + positive/negative tests passing `scripts/ci/verify-pr-evidence.mjs`.
- Never trust spoofable headers (`x-tenant-id`, `x-actor-id`, `x-actor-roles`, `x-actor-permissions`) or hardcode signing secrets in runtime routes.
- Never use `Closes #1`, `Fixes #1`, `Closes #2`, or `Fixes #2` on master tracker issues; always use `Part of #1 (<FEATURE_IDs>)` or `Part of #2 (<FEATURE_IDs>)`.
