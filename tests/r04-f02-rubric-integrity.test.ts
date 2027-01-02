import test from "node:test";
import assert from "node:assert/strict";
import { computeSha256Hex } from "../core/shared/production_kernel";
import { evaluateRubricDeterministic } from "../core/live/live_rubric_star_scoring_adapter";
import { verifyRubricRow } from "../core/live/live_rubric_star_scoring_service";

test("stored STAR evidence survives JSON round trips but rejects score and version changes", () => {
  const payload = evaluateRubricDeterministic({
    sessionId: "example", roleLevel: "senior",
    candidateResponse: "I reduced queue latency by 30% by changing the batch size.",
    rubricCriteria: [{ id: "impact", name: "Impact", weight: 1 }],
  });
  const fields = { id: "row", tenant_id: "org", actor_id: "owner", idempotency_key: "key",
    status: "COMPLETED" as const, version: 1 };
  const row = { ...fields, created_at: "", updated_at: "", payload_json: payload,
    audit_checksum: computeSha256Hex({ ...fields, payload }) };
  assert.deepEqual(verifyRubricRow(JSON.parse(JSON.stringify(row))), JSON.parse(JSON.stringify(row)));
  for (const patch of [{ version: 2 }, { tenant_id: "other" }, { actor_id: "other" },
    { payload_json: { ...payload, overallScore: payload.overallScore + 1 } }]) {
    assert.throws(() => verifyRubricRow({ ...row, ...patch }), { code: "INVALID_RUBRIC_CHECKSUM" });
  }
});
