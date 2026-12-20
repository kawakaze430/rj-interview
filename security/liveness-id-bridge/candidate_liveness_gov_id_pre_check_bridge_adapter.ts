import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  LIVENESS_ID_BRIDGE_TABLE_NAME,
  VERIFICATION_SLA_MS,
  type CreateLivenessIdCheckParsed,
  type LivenessIdBridgePayload,
  type VerificationVerdict,
} from "./candidate_liveness_gov_id_pre_check_bridge_schema";

export function createLivenessIdBridgeSupabaseRepository(): CoreStateRepository<LivenessIdBridgePayload> {
  return createSupabaseStateRepository<LivenessIdBridgePayload>(LIVENESS_ID_BRIDGE_TABLE_NAME);
}

export function evaluateVerificationVerdict(
  livenessScore: number,
  faceMatchScore: number,
  ocrIntegrityPassed: boolean,
): VerificationVerdict {
  if (livenessScore >= 0.85 && faceMatchScore >= 0.85 && ocrIntegrityPassed) {
    return "VERIFIED";
  }
  if (livenessScore >= 0.65 && faceMatchScore >= 0.65) {
    return "REVIEW_REQUIRED";
  }
  return "REJECTED_SPOOF_RISK";
}

export function computeEphemeralMatchHash(params: {
  tenantId: string;
  candidateSessionId: string;
  documentType: LivenessIdBridgePayload["documentType"];
  livenessScore: number;
  faceMatchScore: number;
  ocrIntegrityPassed: boolean;
  ephemeralSelfieToken?: string;
  ephemeralIdDocumentToken?: string;
}): string {
  // Raw ephemeral tokens are hashed in-memory and never persisted in any payload or log.
  return computeSha256Hex({
    tenantId: params.tenantId,
    candidateSessionId: params.candidateSessionId,
    documentType: params.documentType,
    livenessScore: params.livenessScore,
    faceMatchScore: params.faceMatchScore,
    ocrIntegrityPassed: params.ocrIntegrityPassed,
    selfieTokenDigest: params.ephemeralSelfieToken
      ? computeSha256Hex({ token: params.ephemeralSelfieToken })
      : "NONE",
    idDocumentTokenDigest: params.ephemeralIdDocumentToken
      ? computeSha256Hex({ token: params.ephemeralIdDocumentToken })
      : "NONE",
  });
}

export function buildLivenessIdBridgePayload(
  input: CreateLivenessIdCheckParsed,
  tenantId: string,
  degradedMode: boolean,
  verificationLatencyMs: number,
): LivenessIdBridgePayload {
  const verificationVerdict = evaluateVerificationVerdict(
    input.livenessScore,
    input.faceMatchScore,
    input.ocrIntegrityPassed,
  );
  const ephemeralMatchHashSha256 = computeEphemeralMatchHash({
    tenantId,
    candidateSessionId: input.candidateSessionId,
    documentType: input.documentType,
    livenessScore: input.livenessScore,
    faceMatchScore: input.faceMatchScore,
    ocrIntegrityPassed: input.ocrIntegrityPassed,
    ephemeralSelfieToken: input.ephemeralSelfieToken,
    ephemeralIdDocumentToken: input.ephemeralIdDocumentToken,
  });

  const normalizedLatencyMs = Math.max(0, Math.round(verificationLatencyMs));

  return {
    candidateSessionId: input.candidateSessionId,
    consentGranted: true,
    documentType: input.documentType,
    bridgeMode: degradedMode ? "MANUAL_HUMAN_PROCTOR_FALLBACK" : "AUTOMATED_LIVENESS_ID_BRIDGE",
    livenessScore: input.livenessScore,
    faceMatchScore: input.faceMatchScore,
    ocrIntegrityPassed: input.ocrIntegrityPassed,
    verificationVerdict,
    ephemeralMatchHashSha256,
    rawArtifactsPurged: true,
    rawArtifactsRetainedCount: 0,
    verificationLatencyMs: normalizedLatencyMs,
    withinVerificationSla: normalizedLatencyMs < VERIFICATION_SLA_MS,
    degradedMode,
    reviewerNotes: null,
  };
}
