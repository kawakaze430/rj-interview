import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const LIVENESS_ID_BRIDGE_FEATURE_ID = "R04-F55" as const;
export const LIVENESS_ID_BRIDGE_EVENT_TYPE =
  "com.vitatalent.r04.candidate_liveness_gov_id_pre_check_bridge.v1" as const;
export const LIVENESS_ID_BRIDGE_EVENT_SOURCE =
  "/api/v2/rj_interview/candidate-liveness-gov-id-pre-check-bridge" as const;
export const LIVENESS_ID_BRIDGE_TABLE_NAME = "rj_interview_liveness_id_checks_f55" as const;
export const VERIFICATION_SLA_MS = 5000;

export const DocumentTypeSchema = z.enum(["PASSPORT", "NATIONAL_ID", "DRIVERS_LICENSE"]);
export const VerificationVerdictSchema = z.enum([
  "VERIFIED",
  "REVIEW_REQUIRED",
  "REJECTED_SPOOF_RISK",
]);
export const BridgeModeSchema = z.enum([
  "AUTOMATED_LIVENESS_ID_BRIDGE",
  "MANUAL_HUMAN_PROCTOR_FALLBACK",
]);

export const CreateLivenessIdCheckSchema = z.object({
  candidateSessionId: z.string().trim().min(1).max(128),
  consentGranted: z.boolean(),
  documentType: DocumentTypeSchema,
  livenessScore: z.number().min(0).max(1),
  faceMatchScore: z.number().min(0).max(1),
  ocrIntegrityPassed: z.boolean(),
  ephemeralSelfieToken: z.string().trim().min(1).max(4096).optional(),
  ephemeralIdDocumentToken: z.string().trim().min(1).max(4096).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateLivenessIdCheckSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  livenessScore: z.number().min(0).max(1).optional(),
  faceMatchScore: z.number().min(0).max(1).optional(),
  ocrIntegrityPassed: z.boolean().optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteLivenessIdCheckSchema = z.object({
  id: z.string().uuid(),
});

export type DocumentType = z.infer<typeof DocumentTypeSchema>;
export type VerificationVerdict = z.infer<typeof VerificationVerdictSchema>;
export type BridgeMode = z.infer<typeof BridgeModeSchema>;
export type CreateLivenessIdCheckInput = z.input<typeof CreateLivenessIdCheckSchema>;
export type CreateLivenessIdCheckParsed = z.output<typeof CreateLivenessIdCheckSchema>;

export interface LivenessIdBridgePayload {
  candidateSessionId: string;
  consentGranted: true;
  documentType: DocumentType;
  bridgeMode: BridgeMode;
  livenessScore: number;
  faceMatchScore: number;
  ocrIntegrityPassed: boolean;
  verificationVerdict: VerificationVerdict;
  ephemeralMatchHashSha256: string;
  rawArtifactsPurged: true;
  rawArtifactsRetainedCount: 0;
  verificationLatencyMs: number;
  withinVerificationSla: boolean;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type LivenessIdBridgeRow = CoreStateRow<LivenessIdBridgePayload>;
