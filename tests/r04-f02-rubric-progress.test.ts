import assert from "node:assert/strict";
import test from "node:test";
import { computeSha256Hex } from "../core/shared/production_kernel";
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

test("rejects conflicting idempotency-key reuse without another usage write", async () => {
  const repo = createMockCoreStateRepository<RubricEvaluationPayload>();
  const recordUsage = repo.recordUsage.bind(repo);
  let writes = 0;
  repo.recordUsage = async (entry) => {
    writes += 1;
    return recordUsage(entry);
  };
  const service = new LiveRubricStarScoringService({ repository: repo });
  await service.execute(principal, input, "same-key");
  for (const changed of [
    { ...input, candidateResponse: "Different answer" },
    { ...input, reviewerNotes: "Different notes" },
    { ...input, simulateDegraded: true },
  ]) {
    await assert.rejects(service.execute(principal, changed, "same-key"), {
      code: "IDEMPOTENCY_CONFLICT", status: 409,
    });
  }
  const frames = await streamRubricScoring(input.sessionId, (onScored) =>
    service.execute(principal, { ...input, reviewerNotes: "Different notes" }, "same-key", onScored)).text();
  assert.match(frames, /event: error\ndata: {"code":"IDEMPOTENCY_CONFLICT"/);
  assert.doesNotMatch(frames, /event: completed|Different notes/);
  assert.equal(writes, 1);
});

test("checks replay against the original request after an edit", async () => {
  const repo = createMockCoreStateRepository<RubricEvaluationPayload>();
  const service = new LiveRubricStarScoringService({ repository: repo });
  const original = { ...input, reviewerNotes: "Original notes" };
  const created = await service.execute(principal, original, "editable");
  const updated = await service.update(principal, {
    id: created.row.id, expectedVersion: 1, reviewerNotes: "Edited notes",
  });
  const replay = await service.execute(principal, original, "editable");
  assert.equal(replay.replayed, true);
  assert.equal(replay.row.id, created.row.id);
  assert.equal(replay.row.version, updated.version);
  await assert.rejects(
    service.execute(principal, { ...input, reviewerNotes: "Edited notes" }, "editable"),
    { code: "IDEMPOTENCY_CONFLICT" },
  );
});

test("implicit keys distinguish reviewer notes and simulation mode", async () => {
  const service = new LiveRubricStarScoringService({
    repository: createMockCoreStateRepository<RubricEvaluationPayload>(),
  });
  const ordinary = await service.execute(principal, input);
  const annotated = await service.execute(principal, { ...input, reviewerNotes: "Note" });
  const fallback = await service.execute(principal, { ...input, simulateDegraded: true });
  assert.equal(new Set([ordinary.row.id, annotated.row.id, fallback.row.id]).size, 3);
  assert.equal((await service.execute(principal, { ...input, reviewerNotes: "Note" })).replayed, true);
});

test("replays a compatible untouched legacy row but rejects unknown original input", async () => {
  const repo = createMockCoreStateRepository<RubricEvaluationPayload>();
  const service = new LiveRubricStarScoringService({ repository: repo });
  const created = await service.execute(principal, input, "legacy");
  const find = repo.findByIdempotencyKey.bind(repo);
  let version = 1;
  repo.findByIdempotencyKey = async (...args) => {
    const row = await find(...args);
    if (!row) return null;
    const payload = { ...row.payload_json };
    delete payload.createRequestFingerprint;
    // Recreate the original revision as stored before fingerprinting. Removing
    // a field from a modern row without rehashing is corruption, not a legacy row.
    const { id, tenant_id, actor_id, idempotency_key, status } = row;
    const audit_checksum = computeSha256Hex({
      id, tenant_id, actor_id, idempotency_key, status, version, payload,
    });
    return { ...row, version, payload_json: payload, audit_checksum };
  };
  assert.equal((await service.execute(principal, input, "legacy")).row.id, created.row.id);
  version = 2;
  await assert.rejects(service.execute(principal, input, "legacy"), { code: "IDEMPOTENCY_CONFLICT" });
});

test("concurrent creates use one atomic path and report the committed evaluation", { timeout: 2000 }, async () => {
  const base = createMockCoreStateRepository<RubricEvaluationPayload>();
  const insert = base.insert.bind(base);
  const recordUsage = base.recordUsage.bind(base);
  const ready = gate();
  const finish = gate();
  let calls = 0;
  let charges = 0;
  let fingerprint = "";
  const repo = Object.assign(base, {
    async commitEvaluation(
      state: Parameters<typeof insert>[0],
      usage: { eventType: string; requestFingerprint: string },
    ) {
      calls += 1;
      if (calls === 1) {
        fingerprint = usage.requestFingerprint;
        ready.release();
        await finish.promise;
        const row = await insert(state);
        await recordUsage({ tenant_id: state.tenant_id, actor_id: state.actor_id,
          feature_id: "R04-F02", resource_id: row.id, units_consumed: 1,
          event_type: usage.eventType, audit_checksum: row.audit_checksum });
        charges += 1;
        return { row, replayed: false };
      }
      assert.equal(usage.requestFingerprint, fingerprint);
      finish.release();
      // The asynchronous fixture represents the database delivering the committed winner.
      while (charges === 0) await new Promise<void>((resolve) => setImmediate(resolve));
      const row = await base.findByIdempotencyKey(state.tenant_id, state.idempotency_key);
      assert.ok(row);
      return { row, replayed: true };
    },
  });
  repo.insert = async () => { throw new Error("separate insert is not permitted"); };
  repo.recordUsage = async () => { throw new Error("separate usage write is not permitted"); };
  const service = new LiveRubricStarScoringService({ repository: repo });
  const first = service.execute(principal, input, "concurrent");
  await ready.promise;
  const second = service.execute(principal, input, "concurrent");
  const [created, replay] = await Promise.all([first, second]);
  assert.equal(calls, 2);
  assert.equal(charges, 1);
  assert.equal(created.replayed, false);
  assert.equal(replay.replayed, true);
  assert.equal(replay.row.id, created.row.id);
  assert.equal(replay.cloudEvent.data.replayed, true);
  await assert.rejects(service.execute({ ...principal, actorId: "another-actor" }, input, "concurrent"),
    { code: "IDEMPOTENCY_CONFLICT" });
});
