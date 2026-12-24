import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  LOW_SENTIMENT_THRESHOLD,
  REFERENCE_CHECK_TABLE_NAME,
  SUMMARY_SLA_THRESHOLD_SEC,
  type CreateReferenceCheckParsed,
  type ReferenceCheckPayload,
  type ReferenceRiskFlag,
} from "./structured_reference_check_ai_voice_async_flow_schema";

export function createReferenceCheckSupabaseRepository(): CoreStateRepository<ReferenceCheckPayload> {
  return createSupabaseStateRepository<ReferenceCheckPayload>(REFERENCE_CHECK_TABLE_NAME);
}

export function extractEmailDomain(email: string): string {
  const atIndex = email.lastIndexOf("@");
  if (atIndex === -1 || atIndex === email.length - 1) {
    return "";
  }
  return email.slice(atIndex + 1).trim().toLowerCase();
}

export function buildReferenceCheckPayload(
  input: CreateReferenceCheckParsed,
  tenantId: string,
  degradedMode: boolean,
  reviewerNotes: string | null = null,
): ReferenceCheckPayload {
  const refereeDomain = extractEmailDomain(input.refereeEmail);
  const normalizedExpectedDomain = input.expectedCompanyDomain.trim().toLowerCase();
  const domainVerified =
    refereeDomain.length > 0 && refereeDomain === normalizedExpectedDomain;

  const totalSentiment = input.responses.reduce(
    (sum, item) => sum + item.sentimentScore,
    0,
  );
  const overallReferenceScorePct = Number(
    (totalSentiment / input.responses.length).toFixed(2),
  );

  const withinSummarySla = input.summaryLatencySec < SUMMARY_SLA_THRESHOLD_SEC;

  const referenceRiskFlags: ReferenceRiskFlag[] = [];
  if (!domainVerified) {
    referenceRiskFlags.push("UNVERIFIED_REFEREE_DOMAIN");
  }
  if (input.responses.some((item) => item.sentimentScore < LOW_SENTIMENT_THRESHOLD)) {
    referenceRiskFlags.push("LOW_SENTIMENT_SIGNAL");
  }

  const flowMode: ReferenceCheckPayload["flowMode"] = degradedMode
    ? "ASYNC_WEB_FALLBACK"
    : input.channel;

  const dossierDigestSha256 = computeSha256Hex({
    tenantId,
    candidateId: input.candidateId,
    refereeEmail: input.refereeEmail.toLowerCase(),
    refereeDomain,
    expectedCompanyDomain: normalizedExpectedDomain,
    domainVerified,
    channel: input.channel,
    flowMode,
    responses: input.responses,
    overallReferenceScorePct,
    summaryLatencySec: input.summaryLatencySec,
    referenceRiskFlags,
  });

  return {
    candidateId: input.candidateId,
    refereeEmail: input.refereeEmail,
    refereeDomain,
    expectedCompanyDomain: normalizedExpectedDomain,
    domainVerified,
    channel: input.channel,
    flowMode,
    responses: input.responses,
    responseCount: input.responses.length,
    overallReferenceScorePct,
    summaryLatencySec: input.summaryLatencySec,
    withinSummarySla,
    referenceRiskFlags,
    dossierDigestSha256,
    degradedMode,
    reviewerNotes,
  };
}
