import test from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { authenticateServerRequest } from "../src/lib/server-auth-guard";
import { createLiveRubricRouteHandlers } from "../src/app/api/v2/rj_interview/live-rubric-star-scoring/handlers";
import type { RubricEvaluationPayload } from "../core/live/live_rubric_star_scoring_schema";
import {
  createMockAuthLookup,
  createMockCoreStateRepository,
  makeAuthRequest,
  measureP95Ms,
} from "./helpers/batch1-test-harness";

const AUTH = [
  { apiKey: "dlv_f02_owner_a", userId: "u-a", tenantId: "tenant-a", role: "OWNER" as const },
  { apiKey: "dlv_f02_viewer_a", userId: "u-v", tenantId: "tenant-a", role: "VIEWER" as const },
  { apiKey: "dlv_f02_owner_b", userId: "u-b", tenantId: "tenant-b", role: "OWNER" as const },
];

const SAMPLE_BODY = {
  sessionId: "session-f02-1",
  candidateResponse:
    "Situation: Production checkout latency hit 1200ms during peak traffic. Task: I was tasked with bringing P95 under 200ms within 2 weeks. Action: I profiled PostgreSQL queries, added composite indexes, and introduced bounded worker backpressure. Result: P95 dropped to 95ms (92% reduction) with zero errors.",
  roleLevel: "senior",
  rubricCriteria: [
    { id: "star", name: "STAR Completeness", weight: 0.5 },
    { id: "impact", name: "Quantitative Impact", weight: 0.5 },
  ],
};

test("R04-F02 Live Rubric & STAR Scoring: CRUD, determinism, optimistic lock 409, IDOR, SSE, degraded <500ms, and P95 < 650ms", async () => {
  const repo = createMockCoreStateRepository<RubricEvaluationPayload>();
  const mockLookup = createMockAuthLookup(AUTH);
  const handlers = createLiveRubricRouteHandlers({
    repository: repo,
    authenticate: (req, opts) =>
      authenticateServerRequest(req, { ...opts, lookup: mockLookup }),
  });

  // Unauthenticated 401
  const r401 = await handlers.POST(
    makeAuthRequest("/api/v2/rj_interview/live-rubric-star-scoring", {
      method: "POST",
      headers: { "x-tenant-id": "tenant-a" },
      body: SAMPLE_BODY,
    }),
  );
  assert.equal(r401.status, 401);
  assert.equal(r401.headers.get("cache-control"), "no-store");

  // Viewer 403
  const r403 = await handlers.POST(
    makeAuthRequest("/api/v2/rj_interview/live-rubric-star-scoring", {
      method: "POST",
      apiKey: "dlv_f02_viewer_a",
      body: SAMPLE_BODY,
    }),
  );
  assert.equal(r403.status, 403);

  // Create + Idempotent replay
  const c1 = await handlers.POST(
    makeAuthRequest("/api/v2/rj_interview/live-rubric-star-scoring", {
      method: "POST",
      apiKey: "dlv_f02_owner_a",
      headers: { "idempotency-key": "f02-key-1" },
      body: SAMPLE_BODY,
    }),
  );
  assert.equal(c1.status, 201);
  const c1Body = (await c1.json()) as {
    data: { id: string; version: number; payload_json: RubricEvaluationPayload };
  };
  assert.ok(c1Body.data.payload_json.overallScore > 0);

  const c2 = await handlers.POST(
    makeAuthRequest("/api/v2/rj_interview/live-rubric-star-scoring", {
      method: "POST",
      apiKey: "dlv_f02_owner_a",
      headers: { "idempotency-key": "f02-key-1" },
      body: SAMPLE_BODY,
    }),
  );
  assert.equal(c2.status, 200);

  // Determinism across separate executions with identical input
  const c3 = await handlers.POST(
    makeAuthRequest("/api/v2/rj_interview/live-rubric-star-scoring", {
      method: "POST",
      apiKey: "dlv_f02_owner_a",
      headers: { "idempotency-key": "f02-key-2" },
      body: SAMPLE_BODY,
    }),
  );
  const c3Body = (await c3.json()) as {
    data: { payload_json: RubricEvaluationPayload };
  };
  assert.equal(c3Body.data.payload_json.overallScore, c1Body.data.payload_json.overallScore);
  assert.equal(c3Body.data.payload_json.inputFingerprint, c1Body.data.payload_json.inputFingerprint);

  // Cross-tenant IDOR read blocked
  const idor = await handlers.GET(
    makeAuthRequest(`/api/v2/rj_interview/live-rubric-star-scoring?id=${c1Body.data.id}`, {
      apiKey: "dlv_f02_owner_b",
    }),
  );
  assert.equal(idor.status, 404);

  // Optimistic lock update + 409 conflict
  const pOk = await handlers.PATCH(
    makeAuthRequest("/api/v2/rj_interview/live-rubric-star-scoring", {
      method: "PATCH",
      apiKey: "dlv_f02_owner_a",
      body: { id: c1Body.data.id, expectedVersion: 1, reviewerNotes: "Calibrated" },
    }),
  );
  assert.equal(pOk.status, 200);

  const pConflict = await handlers.PATCH(
    makeAuthRequest("/api/v2/rj_interview/live-rubric-star-scoring", {
      method: "PATCH",
      apiKey: "dlv_f02_owner_a",
      body: { id: c1Body.data.id, expectedVersion: 1, reviewerNotes: "Stale" },
    }),
  );
  assert.equal(pConflict.status, 409);

  // Degraded fallback latency < 500ms + SSE
  const t0 = performance.now();
  const sseRes = await handlers.POST(
    makeAuthRequest("/api/v2/rj_interview/live-rubric-star-scoring?stream=sse", {
      method: "POST",
      apiKey: "dlv_f02_owner_a",
      headers: { "idempotency-key": "f02-degraded-1" },
      body: { ...SAMPLE_BODY, simulateDegraded: true },
    }),
  );
  const frames = await sseRes.text();
  const fallbackMs = performance.now() - t0;
  assert.match(frames, /event: completed/);
  assert.match(frames, /"degradedMode":true/);
  assert.doesNotMatch(frames, /event: error/);
  assert.equal(sseRes.status, 200);
  assert.ok(fallbackMs < 500, `Fallback took ${fallbackMs.toFixed(2)}ms`);

  // Delete does not refund usage ledger
  const unitsBefore = await repo.getTotalConsumedUnits("tenant-a", "R04-F02");
  assert.equal(unitsBefore, 3);
  const delRes = await handlers.DELETE(
    makeAuthRequest(`/api/v2/rj_interview/live-rubric-star-scoring?id=${c1Body.data.id}`, {
      method: "DELETE",
      apiKey: "dlv_f02_owner_a",
    }),
  );
  assert.equal(delRes.status, 200);
  assert.equal(await repo.getTotalConsumedUnits("tenant-a", "R04-F02"), unitsBefore);

  // SLA latency check
  const samples: number[] = [];
  for (let i = 0; i < 15; i += 1) {
    const s = performance.now();
    const res = await handlers.POST(
      makeAuthRequest("/api/v2/rj_interview/live-rubric-star-scoring", {
        method: "POST",
        apiKey: "dlv_f02_owner_a",
        headers: { "idempotency-key": `f02-sla-${i}` },
        body: SAMPLE_BODY,
      }),
    );
    samples.push(performance.now() - s);
    assert.equal(res.status, 201);
  }
  assert.ok(measureP95Ms(samples) < 650);
});

test("validates explicit rubric schema versions before writing or starting SSE", async () => {
  const repo = createMockCoreStateRepository<RubricEvaluationPayload>();
  const mockLookup = createMockAuthLookup(AUTH);
  const handlers = createLiveRubricRouteHandlers({
    repository: repo,
    authenticate: (req, opts) =>
      authenticateServerRequest(req, { ...opts, lookup: mockLookup }),
  });
  const path = "/api/v2/rj_interview/live-rubric-star-scoring";

  for (const method of ["POST", "PATCH", "DELETE"] as const) {
    const response = await handlers[method](makeAuthRequest(path, {
      method,
      apiKey: "dlv_f02_owner_a",
      headers: { accept: "text/event-stream" },
      body: { ...SAMPLE_BODY, schemaVersion: 2 },
    }));
    assert.equal(response.status, 400);
    assert.match(response.headers.get("content-type") ?? "", /application\/json/);
    assert.deepEqual(await response.json(), {
      error: {
        code: "UNSUPPORTED_SCHEMA_VERSION",
        message: "Rubric requests must use schemaVersion 1.",
        details: { supportedVersions: [1] },
      },
    });
  }
  assert.deepEqual(await repo.listByTenant("tenant-a"), []);
  const valid = await handlers.POST(makeAuthRequest(path, {
    method: "POST",
    apiKey: "dlv_f02_owner_a",
    body: { ...SAMPLE_BODY, schemaVersion: 1 },
  }));
  assert.equal(valid.status, 201);
});
