import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const CANDIDATE_NPS_FEATURE_ID = "R04-F75" as const;
export const CANDIDATE_NPS_EVENT_TYPE =
  "com.vitatalent.r04.candidate_experience_nps_dropoff_diagnostics.v1" as const;
export const CANDIDATE_NPS_EVENT_SOURCE =
  "/api/v2/rj_interview/candidate-experience-nps-dropoff-diagnostics" as const;
export const CANDIDATE_NPS_TABLE_NAME = "rj_interview_candidate_nps_diagnostics_f75" as const;
export const LATENCY_SPIKE_THRESHOLD_MS = 1000;

export const SurveyResponseItemSchema = z.object({
  candidateSessionId: z.string().trim().min(1).max(128),
  npsScore: z.number().int().min(0).max(10),
  completedInterview: z.boolean(),
  dropOffStep: z.string().trim().min(1).max(120).nullable(),
  micFailureDetected: z.boolean(),
  p95LatencyMs: z.number().min(0).max(30000),
  comment: z.string().trim().max(2000).optional(),
});

export const CreateCandidateNpsDiagnosticsSchema = z.object({
  cohortLabel: z.string().trim().min(2).max(160),
  surveyResponses: z.array(SurveyResponseItemSchema).min(1).max(500),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateCandidateNpsDiagnosticsSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteCandidateNpsDiagnosticsSchema = z.object({
  id: z.string().uuid(),
});

export type SurveyResponseItem = z.infer<typeof SurveyResponseItemSchema>;
export type CreateCandidateNpsDiagnosticsInput = z.input<typeof CreateCandidateNpsDiagnosticsSchema>;
export type CreateCandidateNpsDiagnosticsParsed = z.output<
  typeof CreateCandidateNpsDiagnosticsSchema
>;

export interface DropOffStepSummary {
  step: string;
  dropOffCount: number;
  micFailures: number;
  avgP95LatencyMs: number;
}

export interface CandidateNpsDiagnosticsPayload {
  cohortLabel: string;
  diagnosticsMode: "FULL_NPS_TELEMETRY_ENGINE" | "SURVEY_ONLY_FALLBACK";
  totalResponses: number;
  promotersCount: number;
  passivesCount: number;
  detractorsCount: number;
  npsScore: number;
  completionRatePct: number;
  dropOffRatePct: number;
  micFailureRatePct: number;
  latencySpikeDropOffRatePct: number;
  topDropOffSteps: DropOffStepSummary[];
  diagnosticsDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type CandidateNpsDiagnosticsRow = CoreStateRow<CandidateNpsDiagnosticsPayload>;
