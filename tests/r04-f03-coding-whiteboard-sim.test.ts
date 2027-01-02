import test from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { createCodingWhiteboardRouteHandlers } from "../src/app/api/v2/rj_interview/coding-whiteboard-system-design-sim/handlers";
import type { WhiteboardStatePayload } from "../core/coding/coding_whiteboard_system_design_sim_schema";
import {
  createMockAuthLookup,
  createMockCoreStateRepository,
  makeAuthRequest,
  measureP95Ms,
} from "./helpers/batch1-test-harness";

const AUTH = [
  { apiKey: "dlv_f03_owner_a", userId: "u-a", tenantId: "tenant-a", role: "OWNER" as const },
  { apiKey: "dlv_f03_owner_b", userId: "u-b", tenantId: "tenant-b", role: "OWNER" as const },
];

const SAMPLE_SESSION = {
  sessionTitle: "Distributed Rate Limiter Architecture",
  language: "typescript",
  codeSnapshot: "export const limit = 100;",
  nodes: [{ id: "gw", label: "Gateway", kind: "service", x: 10, y: 20 }],
  edges: [],
  clientId: "client-1",
};

test("R04-F03 Coding Whiteboard & System-Design Sim: Lamport/vector-clock delta merge, compaction, 409 lock, IDOR, and P95 < 45ms", async () => {
  const repo = createMockCoreStateRepository<WhiteboardStatePayload>();
  const handlers = createCodingWhiteboardRouteHandlers({
    repository: repo,
    authLookup: createMockAuthLookup(AUTH),
  });

  // Unauthenticated 401
  const r401 = await handlers.POST(
    makeAuthRequest("/api/v2/rj_interview/coding-whiteboard-system-design-sim", {
      method: "POST",
      body: SAMPLE_SESSION,
    }),
  );
  assert.equal(r401.status, 401);

  // Create session
  const created = await handlers.POST(
    makeAuthRequest("/api/v2/rj_interview/coding-whiteboard-system-design-sim", {
      method: "POST",
      apiKey: "dlv_f03_owner_a",
      headers: { "idempotency-key": "f03-init-1" },
      body: SAMPLE_SESSION,
    }),
  );
  assert.equal(created.status, 201);
  assert.equal(created.headers.get("cache-control"), "no-store");
  const cBody = (await created.json()) as {
    session: { id: string; version: number; payload_json: WhiteboardStatePayload };
  };
  assert.ok(cBody.session.id);

  // Apply delta with Lamport/vector clock + compaction
  const patched = await handlers.PATCH(
    makeAuthRequest("/api/v2/rj_interview/coding-whiteboard-system-design-sim", {
      method: "PATCH",
      apiKey: "dlv_f03_owner_a",
      body: {
        id: cBody.session.id,
        expectedVersion: 1,
        clientId: "client-2",
        lamportClock: 3,
        vectorClock: { "client-2": 1 },
        operations: [
          {
            op: "upsert_node",
            targetId: "redis",
            data: { label: "Redis Cluster", kind: "cache", x: 200, y: 80 },
          },
          {
            op: "upsert_edge",
            targetId: "gw->redis",
            data: { from: "gw", to: "redis", label: "token lookup" },
          },
        ],
        compactSnapshot: true,
      },
    }),
  );
  assert.equal(patched.status, 200);
  const pBody = (await patched.json()) as {
    session: { version: number; payload_json: WhiteboardStatePayload };
  };
  assert.equal(pBody.session.version, 2);
  assert.equal(pBody.session.payload_json.nodes.length, 2);

  // Stale expectedVersion returns 409
  const conflict = await handlers.PATCH(
    makeAuthRequest("/api/v2/rj_interview/coding-whiteboard-system-design-sim", {
      method: "PATCH",
      apiKey: "dlv_f03_owner_a",
      body: {
        id: cBody.session.id,
        expectedVersion: 1,
        clientId: "client-2",
        lamportClock: 4,
        vectorClock: { "client-2": 2 },
        operations: [{ op: "patch_code", targetId: "main", data: { codeSnapshot: "x" } }],
      },
    }),
  );
  assert.equal(conflict.status, 409);

  // Cross-tenant IDOR blocked
  const idor = await handlers.GET(
    makeAuthRequest(`/api/v2/rj_interview/coding-whiteboard-system-design-sim?id=${cBody.session.id}`, {
      apiKey: "dlv_f03_owner_b",
    }),
  );
  assert.equal(idor.status, 404);

  // SLA: P95 delta propagation < 45ms across 25 updates
  const samples: number[] = [];
  let ver = 2;
  for (let i = 0; i < 25; i += 1) {
    const start = performance.now();
    const res = await handlers.PATCH(
      makeAuthRequest("/api/v2/rj_interview/coding-whiteboard-system-design-sim", {
        method: "PATCH",
        apiKey: "dlv_f03_owner_a",
        body: {
          id: cBody.session.id,
          expectedVersion: ver,
          clientId: "client-1",
          lamportClock: ver + 5,
          vectorClock: { "client-1": i + 2 },
          operations: [
            { op: "patch_code", targetId: "code", data: { codeSnapshot: `export const step = ${i};` } },
          ],
        },
      }),
    );
    samples.push(performance.now() - start);
    assert.equal(res.status, 200);
    ver += 1;
  }
  assert.ok(measureP95Ms(samples) < 45, `Expected F03 P95 < 45ms, got ${measureP95Ms(samples).toFixed(2)}ms`);

  // Delete succeeds and preserves immutable usage ledger
  const unitsBefore = await repo.getTotalConsumedUnits("tenant-a", "R04-F03");
  assert.ok(unitsBefore >= 25);
  const del = await handlers.DELETE(
    makeAuthRequest(`/api/v2/rj_interview/coding-whiteboard-system-design-sim?id=${cBody.session.id}`, {
      method: "DELETE",
      apiKey: "dlv_f03_owner_a",
    }),
  );
  assert.equal(del.status, 200);
  assert.ok((await repo.getTotalConsumedUnits("tenant-a", "R04-F03")) >= unitsBefore);
});
