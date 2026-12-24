# Incident Response & Degraded-Mode Runbook — `rj-interview`

## Resilience Defaults (`[SES-2]`)

- **Timeouts:** `1500ms` connect, `5000ms` sync control operations, `30000ms` media/PDF processing.
- **Retries:** Up to `3` jittered exponential retries on `429` and transient `5xx`.
- **Circuit Breaker:** Per-tenant sliding window trips OPEN after `5` failures within `30s` and transitions to HALF_OPEN after `15s` cooldown.
- **Deterministic Fallback:** When internal Aural pools degrade or a tenant's circuit breaker opens, `core/*` engines fall back deterministically in `<500ms`, mark status as `DEGRADED`, preserve checksummed audit trails, and surface degraded-mode indicators in API responses and UI banners.

## Severity Triage

1. **SEV-1 (Auth Bypass / Cross-Tenant IDOR / Data Loss):** Immediately revoke compromised `api_keys`, rotate `RJ_INTERVIEW_SIGNING_SECRET`, inspect `audit_logs`, and block deployment until negative IDOR tests pass.
2. **SEV-2 (Circuit Breaker Cascade / Elevated 5xx):** Verify Supabase pool saturation, confirm deterministic fallback latency `<500ms`, and review per-tenant rate-limit metrics.
3. **SEV-3 (CI Gate Failure / Lint or Type Regression):** Fix root cause on branch; never bypass or weaken `verify-pr-evidence.mjs` or workflow gates.
