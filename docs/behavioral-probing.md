# Behavioral probing (R04-F06)

Apply the core state, workspace and atomic usage migrations before 202701020006_review_behavioral_probes.sql. Use the existing server-only Supabase URL and service role binding. The signed-in session or API key must resolve to one workspace, or select a membership with the workspace query parameter. Keep service credentials out of the browser.

In Interview Studio → Assessments, start a behavioral interview, answer a question and reload the revision. For private sources, the trusted ingestion service inserts approved, redacted questions in r04_f06_questions with a workspace UUID, actor UUID, normalized competency, STAR dimension, question and rationale. Removal excludes that source from future retrieval. Existing snapshots persist until deletion. Search combines full-text matches, related concepts and STAR gaps. A failed search uses the standard bank with a degraded status. The private search timeout is 350 ms.

Use schemaVersion 1. Supply Idempotency-Key on creation. Retry the same input and key after disconnect. On mutation conflicts reload the plan before sending another answer. Page by competency with q, status, limit and the previous nextCursor. Keep the same filters. Use stream=sse for started, question, completed or failed events.

Before release exercise owner, revoked membership, concurrent create, rollback and cursor tests against a disposable migrated database. Measure p95 on production-shaped data separately. To roll back, revert the route and client together before removing the feature RPCs. Preserve the question table, state and usage ledger.
