# Studio review workflows

Part of #2 (R04-F71). Use the blind loop as the reference for new signed workflows.

## Deploy and recover

1. Apply the foundation through `202612240003`, then `202612270001_review_access.sql` and the feature migrations in order with one transaction per migration. The database job applies each twice. Only the application service role may call the review RPC. Keep the existing user JWT limited to personal activity metadata.
2. Provision an independent random `RJ_INTERVIEW_SIGNING_SECRET` of at least 32 characters on every worker. During rotation configure the previous key in `RJ_INTERVIEW_PREVIOUS_SIGNING_SECRET` on all readers before changing writers. New revisions sign with the current key. Retain the previous key until all retained revisions have been verified and re-signed. Quarantine unsigned or malformed history. No external provider is called by this workflow.
3. Test with synthetic accounts on the target schema. Confirm a repeat creates one usage entry, stale edits return 409 and another account sees no evidence. Monitor 403, 409, 429, 503 and the aggregate counts in `rj_review_denials`. The counter measures filtered reads and invisible detail requests, including reads during updates.
4. To roll back, disable the new endpoints and restore the last verified application and compatible key set. Preserve state, grants, audit and meter rows. Reconcile committed requests before resuming. Never roll back to a route that reads private records without projection.

## Add a workflow

Use strict create and patch schemas. Return only HTTP methods from the App Router file. Register a domain workflow with a safe searchable label, explicit readers, immutable business key if applicable, transitions and an allowlisted projection. Include the actor among readers. Install the guard on its table. Every route verifies current membership and accepts a validated `workspace` query UUID for members of multiple workspaces. Use a distinct idempotency key per create and the returned id and expectedVersion for every edit. HTTP mutations never auto-retry. Only creates consume units. Revision notifications carry no scores. A protected record has no generic delete or raw export path. Implement withdrawal as a domain transition when required.

Add the guided form, a focused test under `tests/r04-fNN.test.ts` and a scenario under `tests/database/review/fNN.ts`. The regular verification and database jobs discover them. Exercise the actual Next build, signed session, PostgREST and PostgreSQL, including another tenant, revocation, simultaneous creation, stale edits and a browser retry. Keep external rollout and benchmark claims separate from synthetic CI evidence.

## Blind score lock

An owner or administrator outside the panel creates a loop with 2–15 distinct active reviewer UUIDs. Each participant submits their own score and evidence exactly once. The database rejects changes to locked scores. Peer and AI values stay hidden from each reviewer until submission and from the coordinator until all submit. Only the label is searchable. The API accepts ordinary JSON requests and returns a single projected snapshot even if a client requests events. There is no open score stream to survive revocation. Use a new session for a repeat assessment.

## Uniqueness and concurrent creation

Apply `202612270079_review_concurrent_create.sql` after the review tables and before accepting requests. A table with both an idempotency key and a business key can hit either unique index first. The forward migration sends either collision to the same verified replay check. A replay must match the tenant, actor, original validated request, usage and event type. A new request key for an existing object is still a conflict. Rehearse this with concurrent identical requests, an incompatible key, a different request under the same key, and a ledger read. Preserve this migration during an application rollback.
