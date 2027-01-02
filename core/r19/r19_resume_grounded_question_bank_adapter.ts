import {
  computeSha256Hex,
  DomainError,
  validateAndSortDag,
  verifyEd25519Signature,
  type CoreStateRepository,
} from "../shared/production_kernel";
import { createAtomicUsageStateRepository } from "../shared/supabase_state_repository";
import type {
  AuditChainLink,
  CreateQuestionBankInput,
  GroundedInterviewQuestion,
  QuestionBankPayload,
  ResumeClaim,
  UpdateQuestionBankInput,
} from "./r19_resume_grounded_question_bank_schema";

export function createQuestionBankSupabaseRepository(): CoreStateRepository<QuestionBankPayload> {
  return createAtomicUsageStateRepository<QuestionBankPayload>(
    "rj_interview_core_f05_state_f05",
  );
}

function redactPii(text: string): string {
  return text
    .replace(/\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "[REDACTED_TOKEN]")
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[REDACTED_EMAIL]")
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, "[REDACTED_SSN]")
    .replace(/\b(?:\d[ -]*?){13,19}\b/g, "[REDACTED_CREDIT_CARD]")
    .replace(/\+?\d[\d\s\-()]{7,}\d/g, "[REDACTED_PHONE]");
}

function sanitizeClaimDisplay(claim: ResumeClaim): ResumeClaim {
  return {
    ...claim,
    excerpt: redactPii(claim.excerpt),
    skills: claim.skills.map(redactPii),
  };
}

function generateGroundedQuestions(
  claims: ResumeClaim[],
  targetRole: string,
  degradedMode: boolean,
): GroundedInterviewQuestion[] {
  return claims.map((claim, idx) => {
    const cleanExcerpt = claim.excerpt;
    const skillFocus = claim.skills.slice(0, 3).join(", ");
    const prompt = degradedMode
      ? `[Deterministic Fallback] Walk through your ${claim.section} work (${skillFocus}): "${cleanExcerpt.slice(0, 120)}". What trade-offs did you make?`
      : `For the ${targetRole} role, deep-dive into your ${claim.section} claim involving ${skillFocus} ("${cleanExcerpt.slice(0, 140)}"). How did you measure impact and handle failure modes?`;

    return {
      questionId: `q-${idx + 1}-${claim.claimId}`,
      claimId: claim.claimId,
      prompt,
      expectedSignals: [
        `Concrete architecture/metrics for ${skillFocus}`,
        "Clear personal ownership and trade-off justification",
        "Failure-mode mitigation and post-incident validation",
      ],
      groundedDigest: computeSha256Hex({
        claimId: claim.claimId,
        cleanExcerpt,
        skills: claim.skills,
      }),
    };
  });
}

function computeAuditEntryHash(entry: {
  payloadDigest?: string;
  sequence: number;
  prevHash: string;
  action: string;
  recordedAt: string;
}): string {
  return computeSha256Hex({
    sequence: entry.sequence,
    prevHash: entry.prevHash,
    action: entry.action,
    recordedAt: entry.recordedAt,
    ...(entry.payloadDigest !== undefined ? { payloadDigest: entry.payloadDigest } : {}),
  });
}

function appendAuditLink(
  chain: AuditChainLink[],
  action: string,
  payloadDigest: string,
): AuditChainLink[] {
  if (chain.length && !verifyAuditChainIntegrity(chain)) {
    throw new DomainError("INVALID_AUDIT_CHAIN", "Cannot extend an invalid audit chain.", 409);
  }
  const prevHash = chain.length > 0 ? chain[chain.length - 1].entryHash : "0".repeat(64);
  const sequence = chain.length + 1;
  const recordedAt = new Date().toISOString();
  const entryHash = computeAuditEntryHash({
    sequence,
    prevHash,
    action,
    payloadDigest,
    recordedAt,
  });
  return [
    ...chain,
    { sequence, prevHash, entryHash, action, payloadDigest, recordedAt },
  ];
}

export function verifyAuditChainIntegrity(chain: AuditChainLink[]): boolean {
  if (chain.length === 0) return false;
  for (let i = 0; i < chain.length; i += 1) {
    const entry = chain[i];
    const expectedPrev = i === 0 ? "0".repeat(64) : chain[i - 1].entryHash;
    if (entry.prevHash !== expectedPrev) return false;
    if (entry.sequence !== i + 1) return false;
    if (!/^[a-f0-9]{64}$/.test(entry.entryHash)) return false;
    if (entry.payloadDigest !== undefined && !/^[a-f0-9]{64}$/.test(entry.payloadDigest)) return false;
    if (i > 0 && chain[i - 1].payloadDigest !== undefined && entry.payloadDigest === undefined) return false;
    const expectedEntryHash = computeAuditEntryHash({
      payloadDigest: entry.payloadDigest,
      sequence: entry.sequence,
      prevHash: entry.prevHash,
      action: entry.action,
      recordedAt: entry.recordedAt,
    });
    if (entry.entryHash !== expectedEntryHash) return false;
  }
  return true;
}

// Evaluate a closed vocabulary. Never evaluate tenant-provided source code.
function enforceRules(
  rules: QuestionBankPayload["policyRules"], order: string[], claims: ResumeClaim[],
  blind: boolean, signed: boolean,
) {
  const passed = new Set<string>();
  if (new Set(claims.map(c => c.claimId)).size !== claims.length) {
    throw new DomainError("INVALID_CLAIMS", "Claim IDs must be unique.", 400);
  }
  for (const id of order) {
    const rule = rules.find(item => item.id === id);
    if (!rule) throw new DomainError("INVALID_POLICY", "Unknown policy node.", 400);
    const expression = rule.expression.toLowerCase().replace(/\s+/g, " ").trim();
    let ok: boolean;
    if (rule.category === "resume_grounding" && ["require claims", "claims.length > 0"].includes(expression)) {
      ok = claims.length > 0;
    } else if (rule.category === "blind_redaction" && expression === "strip_pii == true") {
      ok = blind;
    } else if (rule.category === "compliance_boundary" && expression === "signature_verified == true") {
      ok = signed;
    } else if (rule.category === "difficulty_gate" && /^claims\.length >= ([1-9]|1[0-9]|2[0-5])$/.test(expression)) {
      ok = claims.length >= Number(expression.split(" ").at(-1));
    } else {
      throw new DomainError("INVALID_POLICY", "Unsupported policy expression.", 400);
    }
    if (ok && rule.dependsOn.every(dep => passed.has(dep))) passed.add(id);
    else if (rule.failClosed || rule.category !== "difficulty_gate") {
      throw new DomainError("POLICY_DENIED", "Question bank does not satisfy its policy.", 403);
    }
  }
}

export function evaluateQuestionBankPolicy(
  input: CreateQuestionBankInput,
  degradedMode: boolean,
  fallbackReason?: string,
): QuestionBankPayload {
  const evaluatedRuleOrder = validateAndSortDag(
    input.policyRules.map((r) => ({ id: r.id, dependsOn: r.dependsOn })),
    32,
  );

  // Fail-closed Ed25519 signature verification whenever signature or public key is supplied
  let signatureVerified = false;
  if (input.ed25519SignatureBase64 || input.ed25519PublicKeyPem) {
    if (!input.ed25519SignatureBase64 || !input.ed25519PublicKeyPem) {
      throw new DomainError(
        "SIGNATURE_VERIFICATION_FAILED",
        "Both ed25519SignatureBase64 and ed25519PublicKeyPem are required for cryptographic verification.",
        403,
      );
    }
    const trustedKey = process.env.RJ_R19_PUBLIC_KEY_PEM?.trim();
    if (!trustedKey || trustedKey !== input.ed25519PublicKeyPem.trim()) {
      throw new DomainError("SIGNATURE_VERIFICATION_FAILED", "Unknown resume issuer.", 403);
    }
    const valid = verifyEd25519Signature(
      { resumeDigestSha256: input.resumeDigestSha256.toLowerCase(), claims: input.claims },
      input.ed25519SignatureBase64,
      trustedKey,
    );
    if (!valid) {
      throw new DomainError(
        "SIGNATURE_VERIFICATION_FAILED",
        "Ed25519 cryptographic digest verification failed (fail-closed).",
        403,
      );
    }
    signatureVerified = true;
  }

  enforceRules(input.policyRules, evaluatedRuleOrder, input.claims, input.blindRedaction, signatureVerified);
  const sanitizedClaims = input.blindRedaction
    ? input.claims.map(sanitizeClaimDisplay)
    : input.claims;

  const targetRole = input.blindRedaction ? redactPii(input.targetRole) : input.targetRole;
  const questions = generateGroundedQuestions(sanitizedClaims, targetRole, degradedMode);

  const payloadDigest = computeSha256Hex({
    resumeDigestSha256: input.resumeDigestSha256.toLowerCase(),
    claims: sanitizedClaims, targetRole, policyRules: input.policyRules,
    evaluatedRuleOrder,
    questions,
    signatureVerified,
  });

  const auditChain = appendAuditLink([], "CREATE_GROUNDED_BANK", payloadDigest);

  return {
    resumeDigestSha256: input.resumeDigestSha256.toLowerCase(),
    targetRole,
    blindRedaction: input.blindRedaction,
    claims: sanitizedClaims,
    policyRules: input.policyRules,
    evaluatedRuleOrder,
    signatureVerified,
    questions,
    auditChain,
    degradedMode,
    ...(fallbackReason ? { fallbackReason } : {}),
  };
}

export function verifyBankRevision(bank: QuestionBankPayload): boolean {
  if (!Array.isArray(bank.auditChain) || !bank.auditChain.length || !verifyAuditChainIntegrity(bank.auditChain)) return false;
  const head = bank.auditChain[bank.auditChain.length - 1];
  const { resumeDigestSha256, claims, targetRole, policyRules, evaluatedRuleOrder,
    questions, signatureVerified } = bank;
  if (head.action !== "CREATE_GROUNDED_BANK" && head.action !== "UPDATE_GROUNDED_BANK") return false;
  return head.payloadDigest === computeSha256Hex({
    resumeDigestSha256, claims, targetRole, policyRules, evaluatedRuleOrder, questions, signatureVerified,
    ...(head.action === "UPDATE_GROUNDED_BANK" ? { reviewerApprovalNote: bank.reviewerApprovalNote ?? "" } : {}),
  });
}

export function updateQuestionBankPolicy(
  existing: QuestionBankPayload,
  input: UpdateQuestionBankInput,
  degradedMode: boolean,
  fallbackReason?: string,
): QuestionBankPayload {
  if (existing.auditChain.at(-1)?.payloadDigest && !verifyBankRevision(existing)) {
    throw new DomainError("INVALID_AUDIT_CHAIN", "Stored revision no longer matches its audit digest.", 409);
  }
  const policyRules = input.policyRules ?? existing.policyRules;
  const evaluatedRuleOrder = validateAndSortDag(
    policyRules.map((r) => ({ id: r.id, dependsOn: r.dependsOn })),
    32,
  );

  const rawClaims = input.claims ?? existing.claims;
  const sanitizedClaims = existing.blindRedaction
    ? rawClaims.map(sanitizeClaimDisplay)
    : rawClaims;

  const targetRole = existing.blindRedaction ? redactPii(existing.targetRole) : existing.targetRole;
  const suppliedNote = input.reviewerApprovalNote ?? existing.reviewerApprovalNote;
  const reviewerApprovalNote = existing.blindRedaction && suppliedNote !== undefined
    ? redactPii(suppliedNote)
    : suppliedNote;
  const questions = generateGroundedQuestions(sanitizedClaims, targetRole, degradedMode);

  const signatureVerified = existing.signatureVerified && input.claims === undefined &&
    Boolean(existing.auditChain.at(-1)?.payloadDigest);
  enforceRules(policyRules, evaluatedRuleOrder, rawClaims, existing.blindRedaction, signatureVerified);
  const payloadDigest = computeSha256Hex({
    resumeDigestSha256: existing.resumeDigestSha256,
    claims: sanitizedClaims, policyRules, signatureVerified, targetRole,
    evaluatedRuleOrder,
    questions,
    reviewerApprovalNote: reviewerApprovalNote ?? "",
  });

  const auditChain = appendAuditLink(
    existing.auditChain,
    "UPDATE_GROUNDED_BANK",
    payloadDigest,
  );

  const next: QuestionBankPayload = {
    ...existing,
    signatureVerified,
    targetRole,
    claims: sanitizedClaims,
    policyRules,
    evaluatedRuleOrder,
    questions,
    auditChain,
    ...(reviewerApprovalNote !== undefined
      ? { reviewerApprovalNote }
      : {}),
    degradedMode,
    ...(fallbackReason ? { fallbackReason } : {}),
  };
  if (!fallbackReason) delete next.fallbackReason;
  return next;
}
