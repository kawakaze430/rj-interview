import {
  computeSha256Hex,
  validateAndSortDag,
  type CoreStateRepository,
} from "../shared/production_kernel";
import { createSupabaseStateRepository } from "../shared/supabase_state_repository";
import type {
  CoachCheckpoint,
  CreateMockCoachInput,
  MockCoachPayload,
  UpdateMockCoachInput,
} from "./ai_mock_interview_coach_schema";

export function createMockCoachSupabaseRepository(): CoreStateRepository<MockCoachPayload> {
  return createSupabaseStateRepository<MockCoachPayload>(
    "rj_interview_core_f01_state_f01",
  );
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
    checkpoints: [checkpoint],
    degradedMode,
    ...(fallbackReason ? { fallbackReason } : {}),
  };
}

export function advanceMockCoachPlan(
  existing: MockCoachPayload,
  input: UpdateMockCoachInput,
  degradedMode: boolean,
  fallbackReason?: string,
): MockCoachPayload {
  const stages = input.stages ?? existing.stages;
  const executionOrder = validateAndSortDag(
    stages.map((s) => ({ id: s.id, dependsOn: s.dependsOn })),
    32,
  );

  const currentIdx = Math.max(0, executionOrder.indexOf(existing.currentStageId));
  const nextStageId =
    input.currentStageId && executionOrder.includes(input.currentStageId)
      ? input.currentStageId
      : executionOrder[Math.min(currentIdx + 1, executionOrder.length - 1)];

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
    ...(input.candidateTurn ? { candidateTurn: input.candidateTurn } : {}),
    guidanceScore,
    checksum: computeSha256Hex({
      prev: existing.checkpoints[existing.checkpoints.length - 1]?.checksum ?? "genesis",
      stepIndex,
      stageId: nextStageId,
      candidateTurn: input.candidateTurn ?? "",
      guidanceScore,
    }),
    recordedAt: new Date().toISOString(),
  };

  return {
    ...existing,
    stages,
    compiledExecutionOrder: executionOrder,
    currentStageId: nextStageId,
    checkpoints: [...existing.checkpoints, checkpoint],
    degradedMode,
    ...(fallbackReason ? { fallbackReason } : {}),
  };
}
