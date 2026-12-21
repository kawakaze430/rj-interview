import assert from "node:assert/strict";
import test from "node:test";
import {
  evaluateQuestionBankPolicy, updateQuestionBankPolicy, verifyAuditChainIntegrity,
} from "../core/r19/r19_resume_grounded_question_bank_adapter";
import type { CreateQuestionBankInput } from "../core/r19/r19_resume_grounded_question_bank_schema";

const payload: CreateQuestionBankInput = {
  resumeDigestSha256: "a".repeat(64), targetRole: "Engineer (lead@example.test)",
  blindRedaction: true, simulateDegraded: false,
  claims: [{ claimId: "claim-1", section: "project", excerpt: "Built a queue. Contact resume@example.test.",
    skills: ["SQL", "Bearer synthetic-token"] }],
  policyRules: [{ id: "grounding", category: "resume_grounding", expression: "require claims",
    dependsOn: [], failClosed: true }],
};

test("blind claims redact contact details and credentials across stored display fields", () => {
  for (const degraded of [false, true]) {
    const bank = evaluateQuestionBankPolicy(payload, degraded, degraded ? "fixture fallback" : undefined);
    const text = JSON.stringify(bank);
    assert.doesNotMatch(text, /lead@example.test|resume@example.test|synthetic-token/);
    assert.match(bank.targetRole, /REDACTED_EMAIL/);
    assert.ok(bank.claims[0].skills.includes("SQL"));
    assert.match(bank.questions[0].prompt, /REDACTED_TOKEN/);
    assert.equal(bank.questions[0].claimId, "claim-1");
  }
});

test("blind edits sanitize new notes and skills, and recovery clears stale fallback metadata", () => {
  const bank = evaluateQuestionBankPolicy(payload, true, "fixture fallback");
  const updated = updateQuestionBankPolicy(bank, {
    id: "970a5979-bbc5-43d2-ad23-38d72822cc80", expectedVersion: 1, simulateDegraded: false,
    claims: [{ ...payload.claims[0], skills: ["edited@example.test"] }],
    reviewerApprovalNote: "Reviewed by reviewer@example.test",
  }, false);
  assert.doesNotMatch(JSON.stringify(updated), /edited@example.test|reviewer@example.test|fixture fallback/);
  assert.equal(updated.degradedMode, false);
  assert.equal(updated.auditChain.length, 2);
  assert.equal(verifyAuditChainIntegrity(updated.auditChain), true);
});

test("explicit opt-out keeps the supplied display text", () => {
  const result = evaluateQuestionBankPolicy({ ...payload, blindRedaction: false }, false);
  assert.equal(result.claims[0].excerpt, payload.claims[0].excerpt);
  assert.equal(result.targetRole, payload.targetRole);
});

test("invalid dependency graphs are rejected in primary and fallback", () => {
  const bad = { ...payload, policyRules: [{ ...payload.policyRules[0], dependsOn: ["grounding"] }] };
  for (const degraded of [false, true]) {
    assert.throws(() => evaluateQuestionBankPolicy(bad, degraded), { code: "DAG_CYCLE_DETECTED" });
  }
});
