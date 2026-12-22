import assert from "node:assert/strict";
import test from "node:test";
import { AiMockInterviewCoachService } from "../core/ai/ai_mock_interview_coach_service";
import type { AuthenticatedPrincipal } from "../src/lib/server-auth-guard";
import type { CoreStateRepository, CoreStateRow } from "../core/shared/production_kernel";
import type { MockCoachPayload } from "../core/ai/ai_mock_interview_coach_schema";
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

test("mock coach binds create retries to the actor and original payload after edits", async () => {
  let row: CoreStateRow<MockCoachPayload> | null = null;
  let usage = 0;
  const repository: CoreStateRepository<MockCoachPayload> = {
    async findByIdempotencyKey(tenant, key) {
      return row?.tenant_id === tenant && row.idempotency_key === key ? row : null;
    },
    async findById(tenant, id) {
      return row?.tenant_id === tenant && row.id === id ? row : null;
    },
    async listByTenant() { return []; },
    async insert(record) {
      row = { ...record, version: 1, created_at: "", updated_at: "" };
      return row;
    },
    async updateWithOptimisticLock(update) {
      if (!row || row.version !== update.expectedVersion) return null;
      row = { ...row, version: row.version + 1, payload_json: update.payload_json,
        status: update.status, audit_checksum: update.audit_checksum };
      return row;
    },
    async deleteById() { return false; },
    async recordUsage() { usage += 1; },
    async getTotalConsumedUnits() { return usage; },
  };
  const service = new AiMockInterviewCoachService({ repository });
  const principal = { actorId: "actor-1", tenantId: "workspace-1" } as AuthenticatedPrincipal;
  const original = { candidateName: "Example", targetRole: "Engineer",
    difficulty: "mid" as const, stages, simulateDegraded: false };
  const created = await service.createSession(principal, original, "same-key");
  await service.advanceCheckpoint(principal, { ...input, id: created.record.id,
    stages: [stage("replacement")] });
  const retry = await service.createSession(principal, original, "same-key");
  assert.equal(retry.replayed, true);
  assert.equal(retry.record.id, created.record.id);
  assert.equal(retry.record.version, 2);
  await assert.rejects(service.createSession(principal, { ...original, targetRole: "Analyst" }, "same-key"),
    { code: "IDEMPOTENCY_CONFLICT", status: 409 });
  await assert.rejects(service.createSession({ ...principal, actorId: "actor-2" }, original, "same-key"),
    { code: "IDEMPOTENCY_CONFLICT", status: 409 });
  assert.equal(usage, 1);
});

test("answers bind to the preceding prompt and the final answer completes the plan", () => {
  const first = plan();
  const next = advanceMockCoachPlan(first, { ...input, candidateTurn: "My introduction" }, false);
  assert.equal(next.currentStageId, "technical");
  assert.equal(next.completed, false);
  assert.equal(next.checkpoints.at(-1)?.answeredStageId, "intro");
  assert.equal(next.checkpoints.at(-1)?.answeredPrompt, first.checkpoints[0].coachPrompt);
  const final = advanceMockCoachPlan(next, { ...input, expectedVersion: 2, candidateTurn: "My technical answer" }, false);
  assert.equal(final.completed, true);
  assert.equal(final.checkpoints.at(-1)?.answeredStageId, "technical");
  assert.throws(() => advanceMockCoachPlan(final, { ...input, candidateTurn: "Duplicate final answer" }, false),
    { code: "INTERVIEW_COMPLETE", status: 409 });
});
test("an answer cannot rewind or replace the current interview plan", () => {
  assert.throws(() => advanceMockCoachPlan(plan(), { ...input, currentStageId: "intro", candidateTurn: "answer" }, false),
    { code: "INVALID_TRANSITION", status: 400 });
  assert.throws(() => advanceMockCoachPlan(plan(), { ...input, stages: [stage("new")], candidateTurn: "answer" }, false),
    { code: "INVALID_TRANSITION", status: 400 });
});
