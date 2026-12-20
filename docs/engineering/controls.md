# Security & Compliance Controls — `rj-interview`

## Access Control (`[SES-1]`)

- Every `/api/v2/rj_interview/**` route authenticates callers exclusively via `authenticateServerRequest()` (`src/lib/server-auth-guard.ts`), backed by live Supabase `api_keys`, `organization_members`, and `getAuthUser()`.
- Spoofable client identity headers (`x-tenant-id`, `x-actor-id`, `x-actor-roles`, `x-actor-permissions`) are strictly forbidden as trust inputs.
- All authenticated responses set `Cache-Control: no-store`.
- Tenant isolation is enforced at both application query scope (`eq("tenant_id", auth.tenantId)`) and PostgreSQL RLS policies.

## Cryptography & Audit Integrity (`[SES-3]`)

- Audit checksums and state transitions use SHA-256 / HMAC-SHA256 via `node:crypto` with constant-time comparison (`timingSafeEqual`).
- Cryptographic digest verification in policy/governance engines (`R04-F05`) supports SHA-256 and Ed25519 signature verification via `node:crypto`.
- Plaintext secrets are never returned in API payloads, error envelopes, or logs.

## Master Tracker Hygiene

- Issues `#1` and `#2` are multi-feature master trackers (80 features total). Commits and PRs must reference `Part of #1 (<FEATURE_IDs>)` or `Part of #2 (<FEATURE_IDs>)` and must **never** use closing keywords (`Closes #1`, `Fixes #1`, `Closes #2`, `Fixes #2`).
