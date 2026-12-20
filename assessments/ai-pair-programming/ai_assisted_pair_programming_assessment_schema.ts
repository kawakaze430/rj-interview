import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const AI_PAIR_PROGRAMMING_FEATURE_ID = "R04-F42" as const;
export const AI_PAIR_PROGRAMMING_EVENT_TYPE =
  "com.vitatalent.r04.ai_assisted_pair_programming_assessment.v1" as const;
export const AI_PAIR_PROGRAMMING_EVENT_SOURCE =
  "/api/v2/rj_interview/ai-assisted-pair-programming-assessment" as const;
export const AI_PAIR_PROGRAMMING_TABLE_NAME = "rj_interview_ai_pair_programming_f42" as const;
export const DEFAULT_COPILOT_MODEL = "r38-sandbox-copilot-v1" as const;

export const CopilotModeSchema = z.enum([
  "FULL_COPILOT_SANDBOX",
  "LOCAL_STATIC_LINT_FALLBACK",
]);

export const PromptEventSchema = z.object({
  promptId: z.string().trim().min(1).max(120),
  promptText: z.string().trim().min(1).max(4000),
  acceptedWithoutEdit: z.boolean(),
  testsRunAfterAccept: z.boolean(),
  injectedBugCaught: z.boolean(),
  securityFixApplied: z.boolean(),
});

export const CreateAiPairProgrammingSchema = z.object({
  candidateSessionId: z.string().trim().min(1).max(160),
  copilotModel: z.string().trim().min(1).max(120).default(DEFAULT_COPILOT_MODEL),
  promptEvents: z.array(PromptEventSchema).min(1).max(200),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateAiPairProgrammingSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  copilotModel: z.string().trim().min(1).max(120).optional(),
  promptEvents: z.array(PromptEventSchema).min(1).max(200).optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteAiPairProgrammingSchema = z.object({
  id: z.string().uuid(),
});

export type CopilotMode = z.infer<typeof CopilotModeSchema>;
export type PromptEvent = z.infer<typeof PromptEventSchema>;
export type CreateAiPairProgrammingInput = z.input<typeof CreateAiPairProgrammingSchema>;
export type CreateAiPairProgrammingParsed = z.output<typeof CreateAiPairProgrammingSchema>;

export interface AiPairProgrammingPayload {
  candidateSessionId: string;
  copilotModel: string;
  copilotMode: CopilotMode;
  capturedPromptCount: number;
  promptCaptureRatePct: number;
  blindAcceptRatePct: number;
  bugCatchRatePct: number;
  securityFixCount: number;
  verificationRigorScore: number;
  transcriptDigestSha256: string;
  promptEvents: PromptEvent[];
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type AiPairProgrammingRow = CoreStateRow<AiPairProgrammingPayload>;
