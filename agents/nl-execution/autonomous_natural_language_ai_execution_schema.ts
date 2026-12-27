import { z } from "zod";

export const AUTONOMOUS_NL_EXECUTION_FEATURE_ID = "R04-F80";
export const AUTONOMOUS_NL_EXECUTION_EVENT_TYPE =
  "com.vitatalent.r04.autonomous_natural_language_ai_execution.v1";

export const AuralMcpToolSchema = z.enum([
  "compile_interview_rubric",
  "parse_candidate_resume",
  "launch_voice_relay_session",
  "score_competency_transcript",
  "run_integrity_audit",
  "sync_ats_scorecard",
]);

export const CreateAutonomousNlExecutionSchema = z.object({
  naturalLanguageBrief: z.string().trim().min(10).max(4000),
  targetRole: z.string().trim().min(2).max(160),
  candidateCount: z.number().int().min(1).max(5000),
  maxMinutesPerInterview: z.number().int().min(5).max(30).default(20),
  budgetCeilingUsd: z.number().min(1).max(100000),
  rubricApprovedByHiringManager: z.boolean().default(false),
  humanReviewRequiredForShortlist: z.boolean().default(true),
  allowAutonomousRejection: z.boolean().optional().default(false),
  proposedActions: z.array(AuralMcpToolSchema).min(1).max(6),
  simulateDegraded: z.boolean().optional().default(false),
});

export const UpdateAutonomousNlExecutionSchema = z.object({
  id: z.string().trim().min(1).max(128),
  expectedVersion: z.number().int().min(1),
  approveRubric: z.boolean().optional(),
  allowAutonomousRejection: z.boolean().optional(),
  reviewerNotes: z.string().trim().max(2000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export type AuralMcpTool = z.infer<typeof AuralMcpToolSchema>;
export type CreateAutonomousNlExecutionParsed = z.infer<
  typeof CreateAutonomousNlExecutionSchema
>;
export type UpdateAutonomousNlExecutionParsed = z.infer<
  typeof UpdateAutonomousNlExecutionSchema
>;

export interface AutonomousNlExecutionPayload {
  naturalLanguageBrief: string;
  targetRole: string;
  candidateCount: number;
  maxMinutesPerInterview: number;
  budgetCeilingUsd: number;
  estimatedComputeUsd: number;
  withinBudgetCeiling: boolean;
  rubricApprovedByHiringManager: boolean;
  humanReviewRequiredForShortlist: boolean;
  autonomousRejectionForbidden: true;
  proposedActions: AuralMcpTool[];
  deterministicSteps: string[];
  agenticSteps: string[];
  durableWorkflowStages: string[];
  campaignGateState:
    | "AWAITING_HIRING_MANAGER_APPROVAL"
    | "READY_FOR_DURABLE_EXECUTION"
    | "DEGRADED_HITL_HOLD";
  euAiActHighRiskLogged: true;
  executionMode: "AURAL_MCP_DURABLE_ORCHESTRATOR" | "MANUAL_HITL_FALLBACK";
  degradedMode: boolean;
  executionPlanDigestSha256: string;
  reviewerNotes?: string;
}
