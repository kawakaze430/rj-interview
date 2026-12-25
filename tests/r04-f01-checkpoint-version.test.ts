import assert from "node:assert/strict";
import test from "node:test";
import { AiMockInterviewCoachService } from "../core/ai/ai_mock_interview_coach_service";
import type { CoachStageNode, MockCoachPayload } from "../core/ai/ai_mock_interview_coach_schema";
import type { AuthenticatedPrincipal } from "../src/lib/server-auth-guard";
import { createMockCoreStateRepository } from "./helpers/batch1-test-harness";

const principal = {
  tenantId: "workspace",
  actorId: "candidate",
} as AuthenticatedPrincipal;
const stage = (id: string, dependsOn: string[] = []): CoachStageNode => ({
  id,
  dependsOn,
  stageType: "intro",
  promptTemplate: `Discuss ${id}`,
  timeBudgetSec: 300,
});
async function setup() {
  const repository = createMockCoreStateRepository<MockCoachPayload>();
  const coach = new AiMockInterviewCoachService({ repository });
  const { record } = await coach.createSession(principal, {
    candidateName: "Example",
    targetRole: "Engineer",
    difficulty: "mid",
    stages: [stage("intro"), stage("technical", ["intro"])],
    simulateDegraded: false,
  }, "route-checkpoint-test");
  return { coach, repository, id: record.id };
}

test("a stale checkpoint edit cannot be validated against a newer plan", async () => {
  const { coach, id } = await setup();
  await coach.advanceCheckpoint(principal, { id, expectedVersion: 1, simulateDegraded: false });
  await assert.rejects(
    coach.advanceCheckpoint(principal, {
      id,
      expectedVersion: 1,
      simulateDegraded: false,
      stages: [stage("cycle", ["cycle"])],
    }),
    { code: "VERSION_CONFLICT", status: 409 },
  );
  assert.equal((await coach.getById(principal, id)).version, 2);
});

test("a current edit still validates the requested plan", async () => {
  const { coach, id } = await setup();
  await assert.rejects(
    coach.advanceCheckpoint(principal, {
      id,
      expectedVersion: 1,
      simulateDegraded: false,
      stages: [stage("cycle", ["cycle"])],
    }),
    { status: 400 },
  );
  assert.equal((await coach.getById(principal, id)).version, 1);
});

test("concurrent checkpoint writes still conflict at the repository boundary", async () => {
  const { coach, id } = await setup();
  const results = await Promise.allSettled([
    coach.advanceCheckpoint(principal, { id, expectedVersion: 1, candidateTurn: "first", simulateDegraded: false }),
    coach.advanceCheckpoint(principal, { id, expectedVersion: 1, candidateTurn: "second", simulateDegraded: false }),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const rejected = results.find((r) => r.status === "rejected");
  assert.equal(rejected?.reason.code, "VERSION_CONFLICT");
  const saved = await coach.getById(principal, id);
  assert.equal(saved.version, 2);
  assert.equal(saved.payload_json.checkpoints.length, 2);
});

test("identical concurrent and delayed checkpoint retries replay the committed update", async () => {
  const { coach, id } = await setup();
  const update = { id, expectedVersion: 1, candidateTurn: "First answer", simulateDegraded: false };
  const outcomes = await Promise.all([
    coach.advanceCheckpoint(principal, update),
    coach.advanceCheckpoint(principal, update),
  ]);
  assert.equal(outcomes.filter(result => result.replayed).length, 1);
  assert.ok(outcomes.every(result => result.record.version === 2));
  await coach.advanceCheckpoint(principal, { ...update, expectedVersion: 2, candidateTurn: "Final answer" });
  const replay = await coach.advanceCheckpoint(principal, update);
  assert.equal(replay.replayed, true);
  assert.equal(replay.record.version, 3);
  assert.equal(replay.record.payload_json.checkpoints.length, 3);
  await assert.rejects(coach.advanceCheckpoint(principal, { ...update, candidateTurn: "different" }), { code: "VERSION_CONFLICT" });
  await assert.rejects(coach.advanceCheckpoint({ ...principal, actorId: "other" }, update), { code: "VERSION_CONFLICT" });
});
