import {
  computeSha256Hex,
  DomainError,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  SILVER_MEDALIST_SCORE_THRESHOLD,
  SILVER_MEDALIST_TABLE_NAME,
  type CreateSilverMedalistParsed,
  type SilverMedalistPayload,
} from "./automated_candidate_feedback_silver_medalist_pool_schema";

export function createSilverMedalistSupabaseRepository(): CoreStateRepository<SilverMedalistPayload> {
  return createSupabaseStateRepository<SilverMedalistPayload>(SILVER_MEDALIST_TABLE_NAME);
}

const LIABILITY_RISK_PATTERNS: Array<{ term: string; regex: RegExp }> = [
  { term: "age_reference", regex: /\b(too old|culture fit age|younger team|overqualified age)\b/i },
  { term: "medical_or_disability", regex: /\b(medical leave|disability|health condition|pregnancy)\b/i },
  { term: "promise_of_employment", regex: /\b(guarantee you a job|promise to hire|definitely hired)\b/i },
  { term: "protected_class_bias", regex: /\b(nationality|religion|marital status|gender preference)\b/i },
];

export function checkLegalTemplateCompliance(text: string): {
  passed: boolean;
  blockedTerms: string[];
} {
  const blockedTerms: string[] = [];
  for (const pat of LIABILITY_RISK_PATTERNS) {
    if (pat.regex.test(text)) {
      blockedTerms.push(pat.term);
    }
  }
  return { passed: blockedTerms.length === 0, blockedTerms };
}

export function buildSilverMedalistPayload(
  input: CreateSilverMedalistParsed,
  tenantId: string,
  degradedMode: boolean,
): SilverMedalistPayload {
  const legal = checkLegalTemplateCompliance(input.proposedFeedbackDraft);
  if (!legal.passed) {
    throw new DomainError(
      "LEGAL_TEMPLATE_VIOLATION",
      `Candidate feedback draft violates no-liability policy (${legal.blockedTerms.join(", ")}).`,
      400,
      { blockedLiabilityTerms: legal.blockedTerms },
    );
  }

  const silverMedalistQualified = input.finalScorePct >= SILVER_MEDALIST_SCORE_THRESHOLD;
  const crmPoolTagged = !degradedMode && silverMedalistQualified;

  const vettedFeedbackSummary = degradedMode
    ? `Standard template (${input.legalTemplateId}): Thank you for interviewing for ${input.roleFamily}.`
    : `Strengths: ${input.strengths.join("; ")}. ${
        input.growthAreas.length > 0
          ? `Focus areas: ${input.growthAreas.join("; ")}.`
          : ""
      }`.trim();

  const feedbackDigestSha256 = computeSha256Hex({
    tenantId,
    candidateId: input.candidateId,
    legalTemplateId: input.legalTemplateId,
    finalScorePct: input.finalScorePct,
    vettedFeedbackSummary,
    crmPoolTagged,
  });

  return {
    candidateId: input.candidateId,
    roleFamily: input.roleFamily,
    deliveryMode: degradedMode
      ? "TEMPLATE_ONLY_FALLBACK"
      : "POLICY_CONSTRAINED_FEEDBACK_AND_CRM",
    finalScorePct: input.finalScorePct,
    silverMedalistQualified,
    crmPoolTagged,
    targetCrmPoolKey: input.targetCrmPoolKey,
    legalTemplateId: input.legalTemplateId,
    legalCompliancePassed: legal.passed,
    blockedLiabilityTerms: legal.blockedTerms,
    vettedFeedbackSummary,
    feedbackDigestSha256,
    degradedMode,
    reviewerNotes: null,
  };
}
