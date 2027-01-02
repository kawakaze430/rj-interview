import { generateKeyPairSync, sign } from "node:crypto";
import { canonicalJson } from "../core/shared/production_kernel";
import assert from "node:assert/strict";
import test from "node:test";
import {
  evaluateQuestionBankPolicy, updateQuestionBankPolicy, verifyAuditChainIntegrity, verifyBankRevision,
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

test("binds signed claims to the configured issuer and invalidates edited claims", () => {
  const saved = process.env.RJ_R19_PUBLIC_KEY_PEM;
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const message = canonicalJson({ resumeDigestSha256: payload.resumeDigestSha256, claims: payload.claims });
  const signed = { ...payload, ed25519PublicKeyPem: pem,
    ed25519SignatureBase64: sign(null, Buffer.from(message), privateKey).toString("base64") };
  try {
    delete process.env.RJ_R19_PUBLIC_KEY_PEM;
    assert.throws(() => evaluateQuestionBankPolicy(signed, false), { code: "SIGNATURE_VERIFICATION_FAILED" });
    process.env.RJ_R19_PUBLIC_KEY_PEM = pem;
    const bank = evaluateQuestionBankPolicy(signed, false);
    assert.equal(bank.signatureVerified, true);
    const claims = [{ ...payload.claims[0], excerpt: "A different project" }];
    assert.throws(() => evaluateQuestionBankPolicy({ ...signed, claims }, false),
      { code: "SIGNATURE_VERIFICATION_FAILED" });
    const update = { id: "970a5979-bbc5-43d2-ad23-38d72822cc80", claims,
      expectedVersion: 1, simulateDegraded: false };
    const revised = updateQuestionBankPolicy(bank, update, false);
    assert.equal(revised.signatureVerified, false);
    assert.equal(verifyAuditChainIntegrity(revised.auditChain), true);
    revised.auditChain[0].payloadDigest = "0".repeat(64);
    assert.equal(verifyAuditChainIntegrity(revised.auditChain), false);
    assert.throws(() => updateQuestionBankPolicy(revised, update, false), { code: "INVALID_AUDIT_CHAIN" });
  } finally {
    if (saved === undefined) delete process.env.RJ_R19_PUBLIC_KEY_PEM;
    else process.env.RJ_R19_PUBLIC_KEY_PEM = saved;
  }
});


test("the current bank must match the audited revision", () => {
  const bank = evaluateQuestionBankPolicy(payload, false);
  assert.equal(verifyBankRevision(bank), true);
  assert.equal(verifyBankRevision({ ...bank, signatureVerified: true }), false);
  assert.equal(verifyBankRevision({ ...bank, questions: [] }), false);
  assert.equal(verifyBankRevision({ ...bank, claims: [] }), false);
});

test("policy nodes enforce dependencies during creation, fallback and revision", () => {
  const rule = payload.policyRules[0];
  const blind = { ...rule, id: "blind", category: "blind_redaction" as const, expression: "strip_pii == true" };
  const grounding = { ...rule, dependsOn: ["blind"], expression: "claims.length > 0" };
  const subject = { ...payload, policyRules: [grounding, blind] };
  const bank = evaluateQuestionBankPolicy(subject, false);
  assert.deepEqual(bank.evaluatedRuleOrder, ["blind", "grounding"]);
  for (const fallback of [true, false]) {
    assert.throws(() => evaluateQuestionBankPolicy({ ...subject, blindRedaction: false }, fallback),
      { code: "POLICY_DENIED" });
    assert.throws(() => evaluateQuestionBankPolicy({ ...payload,
      policyRules: [{ ...rule, expression: "allow anything" }] }, fallback), { code: "INVALID_POLICY" });
    assert.throws(() => updateQuestionBankPolicy(bank, {
      id: "970a5979-bbc5-43d2-ad23-38d72822cc80", expectedVersion: 1, simulateDegraded: fallback,
      policyRules: [{ ...rule, category: "compliance_boundary", expression: "signature_verified == true" }],
    }, fallback), { code: "POLICY_DENIED" });
  }
});
