import assert from "node:assert/strict";
import test from "node:test";
import { AiMockInterviewCoachService } from "../core/ai/ai_mock_interview_coach_service";
import type { MockCoachRepository } from "../core/ai/ai_mock_interview_coach_adapter";
import type { CreateMockCoachInput, MockCoachPayload } from "../core/ai/ai_mock_interview_coach_schema";
import type { CoreStateRow } from "../core/shared/production_kernel";
import type { AuthenticatedPrincipal } from "../src/lib/server-auth-guard";
import { createMockCoreStateRepository } from "./helpers/batch1-test-harness";

const principal = { tenantId: "workspace", actorId: "actor" } as AuthenticatedPrincipal;
const input: CreateMockCoachInput = { candidateName: "Candidate", targetRole: "Engineer", difficulty: "mid",
  simulateDegraded: false, stages: [{ id: "intro", stageType: "intro", promptTemplate: "Describe your work",
    dependsOn: [], timeBudgetSec: 300 }] };

test("racing coach creates return the persisted winner and charge once", { timeout: 2000 }, async () => {
  const base = createMockCoreStateRepository<MockCoachPayload>();
  let committed: CoreStateRow<MockCoachPayload> | undefined;
  let commits = 0;
  let fingerprint = "";
  let started = 0;
  let release!: () => void;
  const both = new Promise<void>(resolve => { release = resolve; });
  const repository: MockCoachRepository = Object.assign(base, {
    async commitSession(state: Parameters<typeof base.insert>[0], usage: { requestFingerprint: string }) {
      started += 1;
      if (started === 1) fingerprint = usage.requestFingerprint;
      if (started === 2) release();
      await both;
      assert.equal(usage.requestFingerprint, fingerprint);
      if (committed) return { row: committed, replayed: true };
      commits += 1;
      committed = { ...state, version: 1, created_at: "", updated_at: "" };
      return { row: committed, replayed: false };
    },
  });
  repository.insert = async () => { throw new Error("Unexpected split write"); };
  repository.recordUsage = async () => { throw new Error("Unexpected separate charge"); };
  const coach = new AiMockInterviewCoachService({ repository });
  const results = await Promise.all([coach.createSession(principal, input, "same-key"), coach.createSession(principal, input, "same-key")]);
  assert.equal(commits, 1);
  assert.equal(results.filter(result => result.replayed).length, 1);
  assert.equal(results[0].record.id, results[1].record.id);
  assert.equal(results[0].event.auditchecksum, results[1].event.auditchecksum);
});
