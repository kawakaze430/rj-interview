import {
  computeHmacSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  type AutonomousNlExecutionPayload,
  type CreateAutonomousNlExecutionParsed,
} from "./autonomous_natural_language_ai_execution_schema";

const TABLE_NAME = "rj_interview_autonomous_nl_execution_f80";
const ESTIMATED_USD_PER_INTERVIEW_MINUTE = 0.06;

export function createAutonomousNlExecutionSupabaseRepository(): CoreStateRepository<AutonomousNlExecutionPayload> {
  return createSupabaseStateRepository<AutonomousNlExecutionPayload>(TABLE_NAME);
}

export function buildAutonomousNlExecutionPayload(
  input: CreateAutonomousNlExecutionParsed,
  tenantId: string,
  degradedMode: boolean,
  reviewerNotes?: string,
): AutonomousNlExecutionPayload {
  const estimatedComputeUsd = Number(
    (
      input.candidateCount *
      input.maxMinutesPerInterview *
      ESTIMATED_USD_PER_INTERVIEW_MINUTE
    ).toFixed(2),
  );
  const withinBudgetCeiling = estimatedComputeUsd <= input.budgetCeilingUsd;

  const deterministicSteps: string[] = [
    "consent_recording_disclosure",
    "rubric_weight_arithmetic",
    "hard_requirement_knockouts",
    "audio_video_integrity_telemetry",
    "ats_writeback_idempotency_diff",
  ];

  const agenticSteps: string[] = [
    "dynamic_resume_grounded_probing",
    "voice_relay_realtime_turn_taking",
    "verbatim_transcript_citation_extraction",
    "jd_bias_language_linting",
  ];

  const durableWorkflowStages: string[] = [
    "hiring_manager_rubric_approval",
    "candidate_invite_dispatch",
    "reminder_schedule",
    "voice_video_relay_with_failover",
    "transcription_and_rubric_scoring",
    "hitl_shortlist_review_and_ats_sync",
  ];

  const campaignGateState =
    degradedMode || !withinBudgetCeiling
      ? "DEGRADED_HITL_HOLD"
      : input.rubricApprovedByHiringManager
        ? "READY_FOR_DURABLE_EXECUTION"
        : "AWAITING_HIRING_MANAGER_APPROVAL";

  const executionPlanDigestSha256 = computeHmacSha256Hex(
    JSON.stringify({
      tenantId,
      targetRole: input.targetRole,
      candidateCount: input.candidateCount,
      maxMinutesPerInterview: input.maxMinutesPerInterview,
      proposedActions: input.proposedActions,
      campaignGateState,
    }),
    `${tenantId}:${input.targetRole}`,
  );

  return {
    naturalLanguageBrief: input.naturalLanguageBrief,
    targetRole: input.targetRole,
    candidateCount: input.candidateCount,
    maxMinutesPerInterview: input.maxMinutesPerInterview,
    budgetCeilingUsd: input.budgetCeilingUsd,
    estimatedComputeUsd,
    withinBudgetCeiling,
    rubricApprovedByHiringManager: input.rubricApprovedByHiringManager,
    humanReviewRequiredForShortlist: true,
    autonomousRejectionForbidden: true,
    proposedActions: input.proposedActions,
    deterministicSteps,
    agenticSteps,
    durableWorkflowStages,
    campaignGateState,
    euAiActHighRiskLogged: true,
    executionMode:
      degradedMode || !withinBudgetCeiling
        ? "MANUAL_HITL_FALLBACK"
        : "AURAL_MCP_DURABLE_ORCHESTRATOR",
    degradedMode: degradedMode || !withinBudgetCeiling,
    executionPlanDigestSha256,
    ...(reviewerNotes !== undefined ? { reviewerNotes } : {}),
  };
}
