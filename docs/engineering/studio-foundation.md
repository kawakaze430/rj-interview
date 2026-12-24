# Studio foundation rollout

The existing dashboard and v1 endpoints can run without the individual feature branches. Studio activity is read-only. Each editor remains disabled until its feature returns a valid record list.

## Deploy in order

1. Back up the workspace, state and usage tables. Check that workspace and actor IDs correspond to the UUIDs in `organizations` and `organization_members`. Check membership roles and investigate legacy text identifiers before enabling new traffic.
2. Apply the numbered base schema and the R04 state batches through 202612190017. Then apply 202612210001 through 202612210005 in order. Apply `202612240001_core_state_access.sql` in one transaction. This migration changes grants, adds an immutable create fingerprint to every state table and allows either a UUID or an external text resource ID on the usage ledger. Existing UUID entries remain valid. Check external ledger consumers for nullable IDs. Keep the service role on the trusted server. Verify it has SELECT and row-lock privileges on membership and that membership self-reads work under RLS.
3. Run the database contract job on disposable PostgreSQL before promoting. Never run the fixture SQL on tenant databases. Confirm PostgREST sees the new function signatures, membership policies and activity columns. Check both a member and a revoked session in staging.
4. Configure server-only `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` and a managed `RJ_INTERVIEW_SIGNING_SECRET` of at least 32 characters. Configure the public URL and anonymous key for browser authentication. Never reuse the service key as an anonymous key. Deploy the server before enabling feature clients. No new production secret is required for the disposable CI gateway.
5. Exercise /interview-studio using an authenticated cookie. The activity endpoint accepts one feature parameter in R04-F01 through R04-F80. A session sees only its own ID, status, version and update time within its current workspace. The maximum is 50 rows. Explicit API keys are rejected on this endpoint. Monitor 401, 403, 409, 429 and 503 responses, pool waits, settlement failures and replay-to-charge ratios.

## Feature integration contract

All real Studio requests through the shared guard use the PostgreSQL workspace bucket (60 burst, refill 2/s) and shared admission breaker. The activity reader has a separate circuit. Use `TenantCircuitBreaker.shared(scope).run` around each external provider operation and `TenantTokenBucketLimiter.shared(scope).consume` for additional workload quotas. Use stable server-controlled scopes. The synchronous constructors remain secondary process guards for clients on the previous API. They cannot enforce a cluster quota.

Metered creates must use `createAtomicUsageStateRepository(table).insertWithUsage` with the authenticated actor and a canonical fingerprint of the validated request. Supply a stable key, event type and positive units. A conflicting or unverifiable retry returns 409. Unmetered insert replay uses actor, status and payload. Never append a charge to an unmetered replay. Authorize private records before projecting them, including when serving stored responses. Service-role lookups bypass RLS. Apply status and literal search before LIMIT using listByTenant. Recheck access on detail, mutation, export and streaming paths.

## Recovery

Drain new writes and workers first. Revert the application to a compatible build and leave additive schema and restrictive grants in place. Keep metered creates paused if rolling back the RPC or if the previous client cannot read external IDs. Reconcile by tenant, actor, feature, request key and ledger reference before replay. Restore into a separate database and verify record counts, grants and charge invariants before switching traffic. Do not erase new external references or blindly restore broader JWT grants.
