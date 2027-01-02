# Completing a Studio feature PR

Start with the current main branch and the feature handoff in GitHub. Preserve the feature branch history. Merge main into the branch, retarget the PR to main, and test the new head. Keep the original foundation branch while any PR targets it. Never close either multi-feature issue through a feature PR.

## Reusable examples

| Need | Example | Test to adapt |
| --- | --- | --- |
| Authenticated private projections and concurrent submission | #75, F71 | Query as a different reviewer and race two updates |
| Consent and erasure | #54, F50 | Replay a create after withdrawal |
| Multi-party input and frozen sources | #48, F44 | Build five rounds through F71 before creating a packet |
| Versioned approval | #58, F54 | Revoke a signer and reject the scheduled run |
| Expiring grants | #69, F65 | Query eligibility before and after reassessment |
| Adaptive progression | #71, F67 | Restart between two different items and compare with a control |
| Versioned scoring scales | #62, F58 | Test both sides of the level boundary |
| Signed claims | #80, F76 | Verify opt-in and remove access after revocation |
| Outcome joins | #61, F57 | Censor missing windows, join the correct rubric and suppress after opt-out |
| Aggregate drift | #82, F78 | Test 49 and 50 people, exactly 0.35 SD and an opted-out backfill |

## Implementation checklist

1. Confirm the owning requirement in #1 or #2 and the dependencies in #85. Use a separate commit per feature. Retain benchmark limitations and name the external services that still need deployment credentials.
2. For a review workload use the [signed review contract](review-workflows.md). For workers and provider integrations use the foundation admission and atomic usage helpers, then add the domain-specific leases, deadlines, idempotent delivery and provider checks. Do not put irreversible side effects in a retryable state constructor.
3. Enforce tenant, role, object membership and consent on every read and mutation. Search only visible fields before limiting. Avoid returning database rows directly. Make the server own timestamps, signatures, cost and status. Verify post-revocation reads, stale versions, changed idempotency inputs, ledger rollback and cross-tenant replay.
4. Confirm the page mounted by the Studio navigation test. Add a guided form and a signed scenario that exercises a real route in the production build. Respect the workspace bucket. Use independently authenticated actors and synthetic data.
5. Run the repository verification commands and inspect both GitHub jobs on the current PR head. Check migrations twice, the signed database scenario, the build, dependency audit and regression suites. A passing unit fixture alone cannot demonstrate production precision or external delivery.
6. Record the tested commit, actions links, migration order, permissions, rollback and remaining rollout evidence in the PR. After merge, check main again with all previous scenarios enabled. A code merge does not deploy a database or authorize real applicant data.
