import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  APPSEC_ASSESSMENT_TABLE_NAME,
  POC_EXECUTION_SLA_MS,
  TOTAL_STRIDE_CATEGORIES,
  type AppSecAssessmentPayload,
  type CreateAppSecAssessmentParsed,
  type StrideCategory,
  type VulnerabilityPatch,
} from "./appsec_threat_modeling_live_assessment_schema";

export function createAppSecAssessmentSupabaseRepository(): CoreStateRepository<AppSecAssessmentPayload> {
  return createSupabaseStateRepository<AppSecAssessmentPayload>(APPSEC_ASSESSMENT_TABLE_NAME);
}

export function scoreAppSecAssessment(
  vulnerabilityPatches: VulnerabilityPatch[],
  strideCategoriesCovered: StrideCategory[],
): {
  patchesTotal: number;
  verifiedFixesCount: number;
  strideCoveragePct: number;
  appsecScorePct: number;
} {
  const patchesTotal = vulnerabilityPatches.length;
  const verifiedFixesCount = vulnerabilityPatches.filter(
    (patch) =>
      patch.prePatchExploitSucceeded &&
      patch.postPatchExploitBlocked &&
      patch.regressionTestsPassed,
  ).length;
  const uniqueStrideCount = new Set(strideCategoriesCovered).size;
  const rawStrideCoveragePct = (uniqueStrideCount / TOTAL_STRIDE_CATEGORIES) * 100;
  const rawVerifiedFixPct =
    patchesTotal === 0 ? 0 : (verifiedFixesCount / patchesTotal) * 100;
  const strideCoveragePct = Number(rawStrideCoveragePct.toFixed(2));
  const appsecScorePct = Number(
    (rawVerifiedFixPct * 0.7 + rawStrideCoveragePct * 0.3).toFixed(2),
  );

  return {
    patchesTotal,
    verifiedFixesCount,
    strideCoveragePct,
    appsecScorePct,
  };
}

export function buildAppSecAssessmentPayload(
  input: CreateAppSecAssessmentParsed,
  tenantId: string,
  degradedMode: boolean,
): AppSecAssessmentPayload {
  const scored = scoreAppSecAssessment(
    input.vulnerabilityPatches,
    input.strideCategoriesCovered,
  );
  const patchManifestDigestSha256 = computeSha256Hex({
    tenantId,
    candidateSessionId: input.candidateSessionId,
    strideCategoriesCovered: input.strideCategoriesCovered,
    vulnerabilityPatches: input.vulnerabilityPatches,
  });

  return {
    candidateSessionId: input.candidateSessionId,
    assessmentMode: degradedMode ? "STATIC_SAST_FALLBACK" : "LIVE_EXPLOIT_VERIFICATION",
    networkIsolated: input.networkIsolated,
    pocExecutionMs: input.pocExecutionMs,
    withinPocSla: input.pocExecutionMs < POC_EXECUTION_SLA_MS,
    strideCategoriesCovered: input.strideCategoriesCovered,
    strideCoveragePct: scored.strideCoveragePct,
    vulnerabilityPatches: input.vulnerabilityPatches,
    patchesTotal: scored.patchesTotal,
    verifiedFixesCount: scored.verifiedFixesCount,
    appsecScorePct: scored.appsecScorePct,
    patchManifestDigestSha256,
    degradedMode,
    reviewerNotes: null,
  };
}
