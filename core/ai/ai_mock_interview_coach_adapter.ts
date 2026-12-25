import {
  computeSha256Hex,
  DomainError,
  validateAndSortDag,
  type CoreStateRepository,
  type CoreStateRow,
} from "../shared/production_kernel";
import { createSupabaseStateRepository } from "../shared/supabase_state_repository";
import type {
  CoachCheckpoint,
  CreateMockCoachInput,
  MockCoachPayload,
  UpdateMockCoachInput,
} from "./ai_mock_interview_coach_schema";

const COACH_TABLE = "rj_interview_core_f01_state_f01" as const;
type CoachCreateState = Parameters<CoreStateRepository<MockCoachPayload>["insert"]>[0];

export interface MockCoachRepository extends CoreStateRepository<MockCoachPayload> {
  commitSession?(state: CoachCreateState, usage: {
    eventType: string; requestFingerprint: string;
  }): Promise<{ row: CoreStateRow<MockCoachPayload>; replayed: boolean }>;
}

export function createMockCoachSupabaseRepository(): MockCoachRepository {
  const repository = createSupabaseStateRepository<MockCoachPayload>(COACH_TABLE);
  return Object.assign(repository, {
    async commitSession(state: CoachCreateState, usage: { eventType: string; requestFingerprint: string }) {
      const { supabaseAdmin } = await import("@/lib/supabase/admin");
      const { data, error } = await supabaseAdmin.rpc("rj_interview_core_insert_with_usage", {
        p_table_name: COACH_TABLE,
        p_state: state,
        p_units: 1,
        p_event_type: usage.eventType,
        p_request_fingerprint: usage.requestFingerprint,
      });
      if (error?.code === "P0409") {
        throw new DomainError("IDEMPOTENCY_CONFLICT", "This key belongs to a different or unverifiable request.", 409);
      }
      if (error?.code === "PGRST202" || error?.code === "42883") {
        throw new DomainError("COACH_STORAGE_UNAVAILABLE", "Atomic coach session storage is unavailable.", 503);
      }
      if (error || typeof data?.replayed !== "boolean" || !data.row?.id ||
          data.row.tenant_id !== state.tenant_id || data.row.actor_id !== state.actor_id ||
          data.row.idempotency_key !== state.idempotency_key) {
        throw new DomainError("DB_WRITE_FAILED", "Could not save the coach session and usage together.", 500);
      }
      return { row: data.row as CoreStateRow<MockCoachPayload>, replayed: data.replayed };
    },
  });
}

function scoreTurnGuidance(turn: string | undefined, difficulty: string): number {
  if (!turn) return 75;
  const wordCount = turn.trim().split(/\s+/).filter(Boolean).length;
  const hasMetrics = /\b\d+(?:\.\d+)?%|\b\d+ms\b|\b\d+x\b|\b\d+\s*(?:users|rps|qps|ms|sec)/i.test(
    turn,
  );
  const base = Math.min(85, 50 + Math.floor(wordCount * 0.6));
  const metricBonus = hasMetrics ? 12 : 0;
  const diffOffset = difficulty === "staff" ? -4 : difficulty === "junior" ? 4 : 0;
  return Math.max(20, Math.min(100, base + metricBonus + diffOffset));
}

export function compileMockCoachPlan(
  input: CreateMockCoachInput,
  degradedMode: boolean,
  fallbackReason?: string,
): MockCoachPayload {
  const executionOrder = validateAndSortDag(
    input.stages.map((s) => ({ id: s.id, dependsOn: s.dependsOn })),
    32,
  );
  const firstStageId = executionOrder[0];
  const firstStage = input.stages.find((s) => s.id === firstStageId)!;
  const promptText = degradedMode
    ? `[Deterministic Fallback] ${firstStage.promptTemplate}`
    : `[${input.targetRole} · ${input.difficulty.toUpperCase()}] ${firstStage.promptTemplate}`;

  const checkpoint: CoachCheckpoint = {
    stepIndex: 0,
    stageId: firstStageId,
    coachPrompt: promptText,
    guidanceScore: 80,
    checksum: computeSha256Hex({
      stepIndex: 0,
      stageId: firstStageId,
      promptText,
    }),
    recordedAt: new Date().toISOString(),
  };

  return {
    candidateName: input.candidateName,
    targetRole: input.targetRole,
    difficulty: input.difficulty,
    stages: input.stages,
    compiledExecutionOrder: executionOrder,
    currentStageId: firstStageId,
    completed: false,
    checkpoints: [checkpoint],
    degradedMode,
    ...(degradedMode && fallbackReason ? { fallbackReason } : {}),
  };
}

export function advanceMockCoachPlan(
  existing: MockCoachPayload,
  input: UpdateMockCoachInput,
  degradedMode: boolean,
  fallbackReason?: string,
  requestFingerprint?: string,
): MockCoachPayload {
  const stages = input.stages ?? existing.stages;
  const executionOrder = validateAndSortDag(
    stages.map((s) => ({ id: s.id, dependsOn: s.dependsOn })),
    32,
  );

  if (input.currentStageId && !executionOrder.includes(input.currentStageId)) {
    throw new DomainError(
      "INVALID_STAGE",
      "The requested stage is not part of the interview plan.",
      400,
    );
  }
  const priorPoint = existing.checkpoints.at(-1);
  const previousPoint = existing.checkpoints.at(-2);
  const priorComplete = existing.completed ?? Boolean(
    priorPoint?.candidateTurn && previousPoint?.stageId === priorPoint.stageId
      && priorPoint.stageId === existing.compiledExecutionOrder.at(-1)
  );
  if (priorComplete && !input.stages) {
    throw new DomainError("INTERVIEW_COMPLETE", "This interview has already finished.", 409);
  }
  if (input.candidateTurn && input.stages) {
    throw new DomainError("INVALID_TRANSITION", "Save the answer separately from replacing the plan.", 400);
  }
  if (existing.checkpoints.length >= 128) {
    throw new DomainError("CHECKPOINT_LIMIT", "This interview has reached its checkpoint limit.", 409);
  }
  const currentIdx = executionOrder.indexOf(existing.currentStageId);
  const expectedNext = executionOrder[Math.min(currentIdx + 1, executionOrder.length - 1)];
  if (input.candidateTurn && (currentIdx < 0 ||
      (input.currentStageId !== undefined && input.currentStageId !== expectedNext))) {
    throw new DomainError("INVALID_TRANSITION", "An answer must advance from the current stage in plan order.", 400);
  }
  const completed = Boolean(input.candidateTurn && currentIdx === executionOrder.length - 1);
  const nextStageId =
    input.currentStageId ??
    executionOrder[Math.min(currentIdx + 1, executionOrder.length - 1)];

  const stageObj = stages.find((s) => s.id === nextStageId) ?? stages[0];
  const nextPrompt = degradedMode
    ? `[Deterministic Fallback] ${stageObj.promptTemplate}`
    : `[${existing.targetRole} · Follow-Up] ${stageObj.promptTemplate}`;

  const stepIndex = existing.checkpoints.length;
  const guidanceScore = scoreTurnGuidance(input.candidateTurn, existing.difficulty);
  const checkpoint: CoachCheckpoint = {
    stepIndex,
    stageId: nextStageId,
    coachPrompt: nextPrompt,
    ...(input.candidateTurn ? {
      candidateTurn: input.candidateTurn,
      answeredStageId: existing.currentStageId,
      answeredPrompt: priorPoint?.coachPrompt ?? "",
    } : {}),
    ...(requestFingerprint ? { requestVersion: input.expectedVersion, requestFingerprint } : {}),
    guidanceScore,
    checksum: computeSha256Hex({
      prev: existing.checkpoints[existing.checkpoints.length - 1]?.checksum ?? "genesis",
      stepIndex,
      stageId: nextStageId,
      candidateTurn: input.candidateTurn ?? "",
      answeredStageId: input.candidateTurn ? existing.currentStageId : null,
      answeredPrompt: input.candidateTurn ? priorPoint?.coachPrompt ?? "" : null,
      coachPrompt: nextPrompt,
      completed,
      requestFingerprint: requestFingerprint ?? null,
      guidanceScore,
    }),
    recordedAt: new Date().toISOString(),
  };

  const nextPayload: MockCoachPayload = {
    ...existing,
    stages,
    compiledExecutionOrder: executionOrder,
    currentStageId: nextStageId,
    completed,
    checkpoints: [...existing.checkpoints, checkpoint],
    degradedMode,
  };
  if (degradedMode && fallbackReason) {
    nextPayload.fallbackReason = fallbackReason;
  } else {
    delete nextPayload.fallbackReason;
  }
  return nextPayload;
}
