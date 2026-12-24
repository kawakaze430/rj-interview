# Engineering Verification Standards — `rj-interview`

Every pull request and feature batch on `kawakaze430/rj-interview` must satisfy all 4 production layers before merge:

1. **Layer 1 — Normalized Persistence & Migrations (`supabase/migrations/`):**
   - Idempotent PostgreSQL DDL (`CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`).
   - Tenant-scoped composite unique and query indexes (`tenant_id, idempotency_key`, `tenant_id, updated_at DESC`), `ON DELETE CASCADE`, and Row-Level Security (`ALTER TABLE ... ENABLE ROW LEVEL SECURITY`).
   - Live Supabase/PostgreSQL repository classes (`supabaseAdmin.from(...)`) wired into every production API route. **Zero** volatile in-memory `Map`/array runtime adapters inside `src/app/api/**`.
2. **Layer 2 — Domain Logic, Real Cryptography & Resilience (`core/<domain>/`):**
   - Real `node:crypto` primitives ONLY (`HMAC-SHA256`, `AES-256-GCM`, `SHA-256`, `Ed25519`, `timingSafeEqual`). Zero FNV-1a, MD5, or toy hashes.
   - Signing secrets read from validated environment variables (`RJ_INTERVIEW_SIGNING_SECRET`); fail-closed in production if unset.
   - Per-tenant isolation, per-tenant degraded-mode sets, per-tenant sliding-window circuit breakers (`5` failures / `30s`), per-tenant adaptive token-bucket rate limiters (`429`), `Idempotency-Key` deduplication, optimistic locking (`expected_version` -> `409 Conflict`), Kahn's DAG cycle validation (`400`), CloudEvents 1.0 envelopes, and SSE progress streaming where specified.
3. **Layer 3 — Fail-Closed Server-Side Auth & Dedicated Zod Routes (`src/app/api/v2/rj_interview/`):**
   - Centralized server-side auth & RBAC guard (`src/lib/server-auth-guard.ts`) wired to `api_keys` + `organization_members` and `getAuthUser()`.
   - Never trust spoofable client headers (`x-tenant-id`, `x-actor-id`, `x-actor-roles`, `x-actor-permissions`).
   - One dedicated Zod-validated Next.js App Router route per feature plus exact roadmap slug alias routes when specified, returning `400/401/403/409/429/200/201` with `Cache-Control: no-store`.
4. **Layer 4 — Mounted Interactive CRUD UI & Regression Tests (`src/app/(dashboard)/`, `tests/`):**
   - Accessible React CRUD UI mounted in the Next.js App Router wired via authenticated `fetch()` (loading, empty, error, degraded, success states).
   - Positive and negative regression tests emitting a structured JSON test report (`100%` pass, `0` failed, `0` skipped) verified by `node scripts/ci/verify-pr-evidence.mjs --test-report <path>`.

## Required Local & CI Commands

```bash
npm run lint
npx tsc --noEmit
python3 scripts/verify-standalone.py
node scripts/ci/run-node-tests-json.mjs --out reports/test-report.json
node scripts/ci/verify-pr-evidence.mjs --test-report reports/test-report.json
```
