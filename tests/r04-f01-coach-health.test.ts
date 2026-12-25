import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { createMockCoachPoolHealth } from "../core/ai/ai_mock_interview_coach_health";

test("configured health probe degrades on outage and recovers; concurrent probes coalesce", async t => {
  let ready = true;
  let hits = 0;
  const server = createServer((_req, res) => {
    hits += 1;
    res.writeHead(ready ? 204 : 503).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/health`;
  const health = createMockCoachPoolHealth(url, { ttlMs: 20, timeoutMs: 500 });
  assert.deepEqual(await Promise.all([health.isDegraded(), health.isDegraded(), health.isDegraded()]), [false, false, false]);
  assert.equal(hits, 1);
  ready = false;
  await delay(30);
  assert.equal(await health.isDegraded(), true);
  ready = true;
  await delay(30);
  assert.equal(await health.isDegraded(), false);
});

test("unconfigured and invalid health URLs fail safely; no requests are made", async () => {
  for (const url of ["", "not-a-url", "http://external.invalid/health", "https://user:secret@external.invalid/health"]) {
    assert.equal(await createMockCoachPoolHealth(url).isDegraded(), true);
  }
});

test("a stalled local readiness probe selects deterministic fallback within a bound", async t => {
  const server = createServer(() => { /* deliberately no response */ });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/health`;
  const started = performance.now();
  assert.equal(await createMockCoachPoolHealth(url, { timeoutMs: 30 }).isDegraded(), true);
  assert.ok(performance.now() - started < 500);
});
