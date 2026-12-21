import assert from "node:assert/strict";
import test from "node:test";
import {
  advanceMockCoachPlan,
  compileMockCoachPlan,
} from "../core/ai/ai_mock_interview_coach_adapter";
import type {
  CoachStageNode,
  UpdateMockCoachInput,
} from "../core/ai/ai_mock_interview_coach_schema";

const stage = (id: string, dependsOn: string[] = []): CoachStageNode => ({
  id,
  dependsOn,
  stageType: "intro",
  promptTemplate: `Discuss ${id}`,
  timeBudgetSec: 300,
});

const stages = [stage("intro"), stage("technical", ["intro"])];
const input: UpdateMockCoachInput = {
  id: "e0419e1c-fd6c-4c86-b7a9-51dff4d87277",
  expectedVersion: 1,
  simulateDegraded: false,
};
function plan(degradedMode = false) {
  return compileMockCoachPlan(
    {
      candidateName: "Example",
      targetRole: "Engineer",
      difficulty: "mid",
      stages,
      simulateDegraded: degradedMode,
    },
    degradedMode,
    degradedMode ? "Provider unavailable" : undefined,
  );
}

test("a recovered checkpoint does not preserve an earlier fallback reason", () => {
  const prior = plan(true);
  const recovered = advanceMockCoachPlan(prior, input, false);
  assert.equal(recovered.degradedMode, false);
  assert.equal(Object.hasOwn(recovered, "fallbackReason"), false);
  assert.equal(prior.fallbackReason, "Provider unavailable");
  assert.equal(recovered.currentStageId, "technical");
  assert.equal(recovered.checkpoints.length, 2);
});

test("a replaced plan starts at the first topological stage", () => {
  const next = advanceMockCoachPlan(
    plan(),
    { ...input, stages: [stage("followup", ["restart"]), stage("restart")] },
    false,
  );
  assert.deepEqual(next.compiledExecutionOrder, ["restart", "followup"]);
  assert.equal(next.currentStageId, "restart");
  assert.equal(next.checkpoints.at(-1)?.stageId, "restart");
});

test("an explicit stage missing from the plan is rejected", () => {
  assert.throws(
    () => advanceMockCoachPlan(plan(), { ...input, currentStageId: "missing" }, false),
    { code: "INVALID_STAGE", status: 400 },
  );
});

test("an explicit stage in the plan is respected in fallback mode", () => {
  const next = advanceMockCoachPlan(
    plan(),
    { ...input, currentStageId: "intro" },
    true,
    "Provider unavailable",
  );
  assert.equal(next.currentStageId, "intro");
  assert.equal(next.fallbackReason, "Provider unavailable");
  assert.match(next.checkpoints.at(-1)?.coachPrompt ?? "", /Deterministic Fallback/);
});
