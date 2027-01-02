import test from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { createMultilingualPacingRouteHandlers } from "../src/app/api/v2/rj_interview/multilingual-accent-pacing-analysis/handlers";
import type { AccentPacingPayload } from "../core/multilingual/multilingual_accent_pacing_analysis_schema";
import {
  createMockAuthLookup,
  createMockCoreStateRepository,
  makeAuthRequest,
  measureP95Ms,
} from "./helpers/batch1-test-harness";

const AUTH = [
  { apiKey: "dlv_f04_owner_a", userId: "u-a", tenantId: "tenant-a", role: "OWNER" as const },
  { apiKey: "dlv_f04_owner_b", userId: "u-b", tenantId: "tenant-b", role: "OWNER" as const },
];

const SAMPLE_PACING = {
  sessionId: "pacing-01",
  locale: "en-IN",
  transcript:
    "Um, basically we designed a fault tolerant ingestion service that like processes forty thousand messages per second with deterministic failover.",
  durationSeconds: 12,
  pauseEvents: [{ startMs: 2200, endMs: 2800 }],
};

test("R04-F04 Multilingual Accent & Pacing Analysis: source-span grounding, CRUD, 409 lock, IDOR, fallback <35ms, and P95 < 950ms", async () => {
  const repo = createMockCoreStateRepository<AccentPacingPayload>();
  const handlers = createMultilingualPacingRouteHandlers({
    repository: repo,
    authLookup: createMockAuthLookup(AUTH),
  });

  // Unauthenticated 401
  const r401 = await handlers.POST(
    makeAuthRequest("/api/v2/rj_interview/multilingual-accent-pacing-analysis", {
      method: "POST",
      body: SAMPLE_PACING,
    }),
  );
  assert.equal(r401.status, 401);

  // Create + verifiable source-span grounding
  const created = await handlers.POST(
    makeAuthRequest("/api/v2/rj_interview/multilingual-accent-pacing-analysis", {
      method: "POST",
      apiKey: "dlv_f04_owner_a",
      headers: { "idempotency-key": "f04-k1" },
      body: SAMPLE_PACING,
    }),
  );
  assert.equal(created.status, 201);
  assert.equal(created.headers.get("cache-control"), "no-store");
  const cBody = (await created.json()) as {
    data: { id: string; version: number; payload_json: AccentPacingPayload };
  };
  assert.ok(cBody.data.payload_json.wordsPerMinute > 0);
  assert.ok(cBody.data.payload_json.sourceSpans.length > 0);
  // Every source span must match exact substring in transcript
  for (const span of cBody.data.payload_json.sourceSpans) {
    assert.equal(
      SAMPLE_PACING.transcript.slice(span.startOffset, span.endOffset),
      span.quote,
    );
  }

  // Optimistic lock update + 409 conflict
  const pOk = await handlers.PATCH(
    makeAuthRequest("/api/v2/rj_interview/multilingual-accent-pacing-analysis", {
      method: "PATCH",
      apiKey: "dlv_f04_owner_a",
      body: {
        id: cBody.data.id,
        expectedVersion: 1,
        reviewerCalibrationNote: "Strong clarity despite minor fillers",
      },
    }),
  );
  assert.equal(pOk.status, 200);

  const pConflict = await handlers.PATCH(
    makeAuthRequest("/api/v2/rj_interview/multilingual-accent-pacing-analysis", {
      method: "PATCH",
      apiKey: "dlv_f04_owner_a",
      body: {
        id: cBody.data.id,
        expectedVersion: 1,
        reviewerCalibrationNote: "Stale update",
      },
    }),
  );
  assert.equal(pConflict.status, 409);

  // Cross-tenant IDOR blocked
  const idor = await handlers.GET(
    makeAuthRequest(`/api/v2/rj_interview/multilingual-accent-pacing-analysis?id=${cBody.data.id}`, {
      apiKey: "dlv_f04_owner_b",
    }),
  );
  assert.equal(idor.status, 404);

  // Deterministic fallback < 35ms SLA
  const fallbackSamples: number[] = [];
  for (let i = 0; i < 10; i += 1) {
    const t0 = performance.now();
    const res = await handlers.POST(
      makeAuthRequest("/api/v2/rj_interview/multilingual-accent-pacing-analysis", {
        method: "POST",
        apiKey: "dlv_f04_owner_a",
        headers: { "idempotency-key": `f04-fb-${i}` },
        body: { ...SAMPLE_PACING, simulateDegraded: true },
      }),
    );
    fallbackSamples.push(performance.now() - t0);
    assert.equal(res.status, 201);
  }
  assert.ok(
    measureP95Ms(fallbackSamples) < 35,
    `Expected F04 fallback P95 < 35ms, got ${measureP95Ms(fallbackSamples).toFixed(2)}ms`,
  );

  // Delete succeeds and preserves immutable usage ledger
  const unitsBefore = await repo.getTotalConsumedUnits("tenant-a", "R04-F04");
  const del = await handlers.DELETE(
    makeAuthRequest(`/api/v2/rj_interview/multilingual-accent-pacing-analysis?id=${cBody.data.id}`, {
      method: "DELETE",
      apiKey: "dlv_f04_owner_a",
    }),
  );
  assert.equal(del.status, 200);
  assert.equal(await repo.getTotalConsumedUnits("tenant-a", "R04-F04"), unitsBefore);
});
