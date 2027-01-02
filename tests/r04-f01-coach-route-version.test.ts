import assert from "node:assert/strict";
import test from "node:test";
import { createMockCoachRouteHandlers } from "../src/app/api/v2/rj_interview/ai-mock-interview-coach/handlers";
import type { MockCoachPayload } from "../core/ai/ai_mock_interview_coach_schema";
import { createMockAuthLookup, createMockCoreStateRepository, makeAuthRequest } from "./helpers/batch1-test-harness";

const endpoint = "/api/v2/rj_interview/ai-mock-interview-coach";
const apiKey = "dlv_synthetic_coach_fixture";
const principal = { apiKey, userId: "user-fixture", tenantId: "tenant-fixture", role: "OWNER" as const };
const input = { candidateName: "Synthetic Candidate", targetRole: "Engineer",
  stages: [{ id: "intro", stageType: "intro", promptTemplate: "Describe a project" }] };

test("unsupported coach POST/PATCH versions fail before streaming or persistence", async () => {
  const repository = createMockCoreStateRepository<MockCoachPayload>();
  const handlers = createMockCoachRouteHandlers({ repository, authLookup: createMockAuthLookup([principal]) });
  for (const method of ["POST", "PATCH"] as const) {
    const response = await handlers[method](makeAuthRequest(endpoint, { method, apiKey,
      headers: { accept: "text/event-stream" }, body: { ...input, schemaVersion: 2 } }));
    assert.equal(response.status, 400);
    assert.match(response.headers.get("content-type") ?? "", /application\/json/);
    assert.equal((await response.json()).error.code, "UNSUPPORTED_SCHEMA_VERSION");
  }
  assert.equal((await repository.listByTenant(principal.tenantId, 10)).length, 0);
});

test("legacy and explicit v1 coach creates replay the same session", async () => {
  const repository = createMockCoreStateRepository<MockCoachPayload>();
  const handlers = createMockCoachRouteHandlers({ repository, authLookup: createMockAuthLookup([principal]) });
  const create = (body: unknown) => handlers.POST(makeAuthRequest(endpoint, { method: "POST", apiKey,
    headers: { "idempotency-key": "synthetic-coach-version-test" }, body }));
  const first = await create(input);
  const replay = await create({ ...input, schemaVersion: 1 });
  assert.equal(first.status, 201);
  assert.equal(replay.status, 200);
  assert.equal((await first.json()).data.id, (await replay.json()).data.id);
  assert.equal(await repository.getTotalConsumedUnits(principal.tenantId, "R04-F01"), 1);
});
