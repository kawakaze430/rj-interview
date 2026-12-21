import assert from "node:assert/strict";
import test from "node:test";
import { LiveRubricStarScoringService } from "../core/live/live_rubric_star_scoring_service";
import { streamRubricScoring } from "../core/live/live_rubric_star_scoring_stream";
import type { RubricEvaluationPayload } from "../core/live/live_rubric_star_scoring_schema";
import type { AuthenticatedPrincipal } from "../src/lib/server-auth-guard";
import { createMockCoreStateRepository } from "./helpers/batch1-test-harness";

const principal: AuthenticatedPrincipal = {
  actorId: "owner",
  tenantId: "test-tenant",
  role: "OWNER",
  permissions: ["core:write"],
  authMethod: "api_key",
};

const input = {
  sessionId: "practice",
  roleLevel: "senior",
  candidateResponse: "Situation: Checkout was slow. Task: Fix latency. Action: Profiled queries. Result: Latency fell 20%.",
  rubricCriteria: [{ id: "star", name: "STAR completeness", weight: 1 }],
};

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

test("streams validation before lookup and scoring before persistence and ledger completion", { timeout: 2000 }, async () => {
  const lookup = gate();
  const save = gate();
  const ledger = gate();
  const repo = createMockCoreStateRepository<RubricEvaluationPayload>();
  const find = repo.findByIdempotencyKey.bind(repo);
  const insert = repo.insert.bind(repo);
  const recordUsage = repo.recordUsage.bind(repo);
  repo.findByIdempotencyKey = async (...args) => {
    await lookup.promise;
    return find(...args);
  };
  repo.insert = async (row) => {
    await save.promise;
    return insert(row);
  };
  let recorded = false;
  repo.recordUsage = async (entry) => {
    await ledger.promise;
    const result = await recordUsage(entry);
    recorded = true;
    return result;
  };
  const service = new LiveRubricStarScoringService({ repository: repo });
  const response = streamRubricScoring(input.sessionId, (onScored) =>
    service.execute(principal, input, "first", onScored));
  assert.match(response.headers.get("content-type") ?? "", /^text\/event-stream/);
  const reader = response.body!.getReader();
  const next = async () => new TextDecoder().decode((await reader.read()).value);
  try {
    assert.match(await next(), /"stage":"validated"/);
    lookup.release();
    assert.match(await next(), /"stage":"scored"/);
    save.release();
    ledger.release();
    assert.match(await next(), /event: completed/);
    assert.equal(recorded, true);
    assert.equal((await reader.read()).done, true);
  } finally {
    lookup.release();
    save.release();
    ledger.release();
    await reader.cancel();
  }
});

test("keeps fallback and replay metadata while avoiding duplicate usage", async () => {
  const repo = createMockCoreStateRepository<RubricEvaluationPayload>();
  const recordUsage = repo.recordUsage.bind(repo);
  let writes = 0;
  repo.recordUsage = async (entry) => {
    writes += 1;
    return recordUsage(entry);
  };
  const service = new LiveRubricStarScoringService({ repository: repo });
  const run = () => streamRubricScoring(input.sessionId, (onScored) =>
    service.execute(principal, { ...input, simulateDegraded: true }, "fallback", onScored)).text();

  assert.match(await run(), /"stage":"fallback_scored".*"replayed":false/);
  assert.match(await run(), /"stage":"fallback_scored".*"replayed":true/);
  assert.equal(writes, 1);
});

test("emits a safe terminal error instead of completion when persistence fails", async () => {
  const repo = createMockCoreStateRepository<RubricEvaluationPayload>();
  repo.insert = async () => { throw new Error("private database details"); };
  const service = new LiveRubricStarScoringService({ repository: repo });
  const response = streamRubricScoring(input.sessionId, (onScored) =>
    service.execute(principal, input, "failure", onScored));
  const frames = await response.text();
  assert.match(frames, /event: error\ndata: {"code":"SCORING_FAILED"/);
  assert.doesNotMatch(frames, /private database details|event: completed/);
});

test("disconnect stops frames without aborting persistence", async () => {
  const resume = gate();
  const repo = createMockCoreStateRepository<RubricEvaluationPayload>();
  const service = new LiveRubricStarScoringService({ repository: repo });
  const pending = resume.promise.then(() => service.execute(principal, input, "disconnect"));
  const response = streamRubricScoring(input.sessionId, async (onScored) => {
    const result = await pending;
    onScored({ overallScore: result.row.payload_json.overallScore, degradedMode: false, replayed: false });
    return result;
  });
  await response.body!.cancel();
  resume.release();
  const result = await pending;
  assert.equal((await repo.findById(principal.tenantId, result.row.id))?.id, result.row.id);
});
