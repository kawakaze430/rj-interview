import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  AI_PAIR_PROGRAMMING_TABLE_NAME,
  type AiPairProgrammingPayload,
  type CopilotMode,
  type CreateAiPairProgrammingParsed,
  type PromptEvent,
} from "./ai_assisted_pair_programming_assessment_schema";

export function createAiPairProgrammingSupabaseRepository(): CoreStateRepository<AiPairProgrammingPayload> {
  return createSupabaseStateRepository<AiPairProgrammingPayload>(AI_PAIR_PROGRAMMING_TABLE_NAME);
}

export function evaluatePromptEvents(promptEvents: PromptEvent[]): {
  capturedPromptCount: number;
  promptCaptureRatePct: number;
  blindAcceptRatePct: number;
  bugCatchRatePct: number;
  securityFixCount: number;
  verificationRigorScore: number;
} {
  const capturedPromptCount = promptEvents.length;
  const promptCaptureRatePct = 100;

  let blindAcceptCount = 0;
  let testsRunCount = 0;
  let bugCatchCount = 0;
  let securityFixCount = 0;

  for (const event of promptEvents) {
    if (event.acceptedWithoutEdit && !event.testsRunAfterAccept) {
      blindAcceptCount += 1;
    }
    if (event.testsRunAfterAccept) {
      testsRunCount += 1;
    }
    if (event.injectedBugCaught) {
      bugCatchCount += 1;
    }
    if (event.securityFixApplied) {
      securityFixCount += 1;
    }
  }

  const blindAcceptRatio = blindAcceptCount / capturedPromptCount;
  const testsRunRatio = testsRunCount / capturedPromptCount;
  const bugCatchRatio = bugCatchCount / capturedPromptCount;
  const securityFixRatio = securityFixCount / capturedPromptCount;

  const blindAcceptRatePct = Number((blindAcceptRatio * 100).toFixed(2));
  const bugCatchRatePct = Number((bugCatchRatio * 100).toFixed(2));

  const rawRigor =
    40 * testsRunRatio +
    35 * bugCatchRatio +
    25 * securityFixRatio -
    30 * blindAcceptRatio;
  const verificationRigorScore = Number(Math.min(100, Math.max(0, rawRigor)).toFixed(2));

  return {
    capturedPromptCount,
    promptCaptureRatePct,
    blindAcceptRatePct,
    bugCatchRatePct,
    securityFixCount,
    verificationRigorScore,
  };
}

export function resolveCopilotMode(degradedMode: boolean): CopilotMode {
  return degradedMode ? "LOCAL_STATIC_LINT_FALLBACK" : "FULL_COPILOT_SANDBOX";
}

export function buildAiPairProgrammingPayload(
  input: CreateAiPairProgrammingParsed,
  tenantId: string,
  degradedMode: boolean,
): AiPairProgrammingPayload {
  const copilotMode = resolveCopilotMode(degradedMode);
  const metrics = evaluatePromptEvents(input.promptEvents);
  const transcriptDigestSha256 = computeSha256Hex({
    tenantId,
    candidateSessionId: input.candidateSessionId,
    copilotModel: input.copilotModel,
    copilotMode,
    promptEvents: input.promptEvents,
  });

  return {
    candidateSessionId: input.candidateSessionId,
    copilotModel: input.copilotModel,
    copilotMode,
    capturedPromptCount: metrics.capturedPromptCount,
    promptCaptureRatePct: metrics.promptCaptureRatePct,
    blindAcceptRatePct: metrics.blindAcceptRatePct,
    bugCatchRatePct: metrics.bugCatchRatePct,
    securityFixCount: metrics.securityFixCount,
    verificationRigorScore: metrics.verificationRigorScore,
    transcriptDigestSha256,
    promptEvents: input.promptEvents,
    degradedMode,
    reviewerNotes: null,
  };
}
