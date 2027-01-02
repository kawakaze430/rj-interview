import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { createServerClient } from "@supabase/ssr";
import { createServer, request } from "node:http";
import { once } from "node:events";
import test from "node:test";
import type { AddressInfo } from "node:net";
import { createMockAuthLookup, makeAuthRequest } from "../helpers/batch1-test-harness";

const dbApi = "http://127.0.0.1:3311";
const jwtSecret = process.env.COACH_FIXTURE_JWT_SECRET;
const tenantId = "00000000-0000-0000-0000-000000000101";
const otherTenantId = "00000000-0000-0000-0000-000000000102";
const actorId = "00000000-0000-0000-0000-000000000201";

function token(role: "service_role" | "authenticated", subject = actorId) {
  assert.ok(jwtSecret);
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = encode({ alg: "HS256", typ: "JWT" }) + "." + encode({
    role, sub: subject, aud: "authenticated", exp: Math.floor(Date.now() / 1000) + 1200,
  });
  return unsigned + "." + createHmac("sha256", jwtSecret).update(unsigned).digest("base64url");
}

test("coach HTTP handlers commit once through local PostgREST and PostgreSQL", { timeout: 720_000 }, async (t) => {
  const authToken = token("authenticated");
  const loadActor = "00000000-0000-0000-0000-000000000203";
  const loadToken = token("authenticated", loadActor);
  const authUser = { id: actorId, aud: "authenticated", role: "authenticated", email: "coach-fixture@example.test",
    app_metadata: { provider: "email", providers: ["email"] }, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };
  let appOrigin = "";
  let authUserLookups = 0;
  let poolHealthy = true;
  const proxy = createServer((incoming, outgoing) => {
    const path = incoming.url;
    // Only this loopback fixture recognizes its synthetic authenticated session token.
    if (appOrigin && incoming.headers.origin === appOrigin) {
      outgoing.setHeader("access-control-allow-origin", appOrigin);
      outgoing.setHeader("access-control-allow-headers", "authorization, apikey, content-type, x-client-info");
      outgoing.setHeader("access-control-allow-methods", "GET, POST, PATCH, OPTIONS");
    }
    if (incoming.method === "OPTIONS") {
      outgoing.writeHead(204).end();
      return;
    }
    if (path === "/fixture-aural-pool-health" && incoming.method === "GET") {
      outgoing.writeHead(poolHealthy ? 204 : 503).end();
      return;
    }
    if (path === "/auth/v1/user" && incoming.method === "GET") {
      authUserLookups += 1;
      const load = incoming.headers.authorization === "Bearer " + loadToken;
      const valid = load || incoming.headers.authorization === "Bearer " + authToken;
      outgoing.writeHead(valid ? 200 : 401, { "content-type": "application/json" });
      outgoing.end(JSON.stringify(valid ? { ...authUser, id: load ? loadActor : actorId } : { message: "Invalid synthetic session" }));
      return;
    }
    if (!path?.startsWith("/rest/v1/")) {
      outgoing.writeHead(404).end();
      return;
    }
    // This loopback-only fixture models the Supabase REST path prefix.
    const upstream = request(dbApi + path.slice("/rest/v1".length), {
      method: incoming.method,
      headers: { ...incoming.headers, host: "127.0.0.1:3311" },
    }, (reply) => {
      outgoing.writeHead(reply.statusCode ?? 502, reply.headers);
      reply.pipe(outgoing);
    });
    upstream.on("error", () => outgoing.destroy());
    incoming.pipe(upstream);
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  t.after(() => { proxy.close(); proxy.closeAllConnections(); });
  process.env.SUPABASE_URL = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  process.env.SUPABASE_SERVICE_ROLE_KEY = token("service_role");
  process.env.SUPABASE_ANON_KEY = "coach-fixture-anon-key";
  const { createMockCoachSupabaseRepository } = await import("../../core/ai/ai_mock_interview_coach_adapter");
  const { createMockCoachRouteHandlers } = await import(
    "../../src/app/api/v2/rj_interview/ai-mock-interview-coach/handlers"
  );
  const repository = createMockCoachSupabaseRepository();
  const apiKey = "dlv_synthetic_coach_postgrest";
  const otherApiKey = "dlv_synthetic_coach_other_tenant";
  const endpoint = "/api/v2/rj_interview/ai-mock-interview-coach";
  const handlers = createMockCoachRouteHandlers({ repository, authLookup: createMockAuthLookup([
    { apiKey, userId: actorId, tenantId, role: "OWNER" },
    { apiKey: otherApiKey, userId: "00000000-0000-0000-0000-000000000202", tenantId: otherTenantId, role: "OWNER" },
  ]) });
  const input = { schemaVersion: 1, candidateName: "Synthetic candidate", targetRole: "Engineer",
    difficulty: "mid", stages: [{ id: "intro", stageType: "intro",
      promptTemplate: "Describe a project", dependsOn: [], timeBudgetSec: 300 }] };
  const key = "postgrest-coach-race";
  const create = (body: unknown = input, accept = "application/json") =>
    handlers.POST(makeAuthRequest(endpoint, { method: "POST", apiKey, body,
      headers: { "idempotency-key": key, accept } }));

  assert.equal((await handlers.POST(makeAuthRequest(endpoint, { method: "POST", body: input }))).status, 401);
  const responses = await Promise.all(Array.from({ length: 6 }, () => create()));
  const statuses = responses.map((response) => response.status);
  assert.deepEqual(statuses.sort(), [200, 200, 200, 200, 200, 201]);
  assert.equal(responses.filter(({ status }) => status === 200).length, 5);
  const result = await Promise.all(responses.map((reply) => reply.json()));
  const id = result[0].data.id;
  assert.ok(result.every(({ data }) => data.id === id && data.version === 1));
  assert.equal(await repository.getTotalConsumedUnits(tenantId, "R04-F01"), 1);
  assert.equal((await repository.listByTenant(tenantId)).length, 1);

  const changed = await create({ ...input, targetRole: "Analyst" });
  assert.equal(changed.status, 409);
  assert.equal((await changed.json()).error.code, "IDEMPOTENCY_CONFLICT");
  assert.equal((await handlers.GET(makeAuthRequest(endpoint + "?id=" + id, { apiKey: otherApiKey }))).status, 404);
  const patch = (answer: string) => handlers.PATCH(makeAuthRequest(endpoint, { method: "PATCH", apiKey,
    body: { schemaVersion: 1, id, expectedVersion: 1, candidateTurn: answer } }));
  const updates = await Promise.all([patch("I measured a 20% improvement."), patch("I led a small team.")]);
  assert.deepEqual(updates.map((reply) => reply.status).sort(), [200, 409]);
  const saved = await handlers.GET(makeAuthRequest(endpoint + "?id=" + id, { apiKey }));
  assert.equal(saved.status, 200);
  const savedRow = (await saved.json()).data;
  assert.equal(savedRow.version, 2);
  assert.equal(savedRow.payload_json.completed, true);
  const winnerAnswer = savedRow.payload_json.checkpoints.at(-1).candidateTurn;
  const retryPatch = await patch(winnerAnswer);
  assert.equal(retryPatch.status, 200);
  const retryPatchBody = await retryPatch.json();
  assert.equal(retryPatchBody.replayed, true);
  assert.equal(retryPatchBody.data.version, 2);
  assert.equal(retryPatchBody.data.payload_json.checkpoints.length, 2);

  const replay = await create(input, "text/event-stream");
  assert.match(replay.headers.get("content-type") ?? "", /text\/event-stream/);
  const frames = (await replay.text()).trim().split("\n\n");
  assert.equal(frames.length, 2);
  assert.ok(frames[0].startsWith("event: progress\n"));
  assert.ok(frames[1].startsWith("event: completed\n"));
  const completed = JSON.parse(frames[1].split("\n")[1].slice("data: ".length));
  assert.equal(completed.replayed, true);
  assert.equal(completed.record.id, id);
  assert.equal(completed.record.version, 2);
  assert.equal(await repository.getTotalConsumedUnits(tenantId, "R04-F01"), 1);

  const refused = await fetch(dbApi + "/rpc/rj_interview_core_insert_with_usage", {
    method: "POST",
    headers: { authorization: `Bearer ${token("authenticated")}`, "content-type": "application/json" },
    body: JSON.stringify({ p_table_name: "rj_interview_core_f01_state_f01", p_state: {},
      p_units: 1, p_event_type: "fixture", p_request_fingerprint: "fixture" }),
  });
  assert.ok([401, 403, 404].includes(refused.status), `Expected permission refusal; received ${refused.status}`);

  await t.test("durable coach job recovers after a lost lease and charges once", async () => {
    const { SupabaseMockCoachJobs } = await import("../../core/ai/ai_mock_interview_coach_jobs");
    const { AiMockInterviewCoachService } = await import("../../core/ai/ai_mock_interview_coach_service");
    const { CreateMockCoachSchema } = await import("../../core/ai/ai_mock_interview_coach_schema");
    const jobs = new SupabaseMockCoachJobs(new AiMockInterviewCoachService({ repository }), repository);
    const syntheticPrincipal = { tenantId: otherTenantId, actorId: "00000000-0000-0000-0000-000000000202",
      role: "OWNER" as const, permissions: ["core:write" as const], authMethod: "session" as const };
    const queuedInput = CreateMockCoachSchema.parse({ ...input, candidateName: "Interrupted synthetic job" });
    const jobId = await jobs.enqueue(syntheticPrincipal, queuedInput, "recoverable-fixture");
    assert.equal(await jobs.enqueue(syntheticPrincipal, queuedInput, "recoverable-fixture"), jobId);
    await assert.rejects(jobs.enqueue(syntheticPrincipal, { ...queuedInput, targetRole: "Other" }, "recoverable-fixture"),
      { code: "IDEMPOTENCY_CONFLICT" });
    await assert.rejects(jobs.enqueue({ ...syntheticPrincipal, actorId }, queuedInput, "recoverable-fixture"),
      { code: "IDEMPOTENCY_CONFLICT" });
    const lost = await jobs.claim(jobId, 1);
    assert.ok(lost);
    assert.equal(await jobs.claim(jobId), null);
    await delay(1150); // Simulate a worker loss, with no deployment or real data.
    const recovered = await jobs.claim(jobId);
    assert.ok(recovered);
    assert.notEqual(recovered.lease_id, lost.lease_id);
    assert.equal(await jobs.finish(lost, null, "VALIDATION_ERROR", false), false);
    const completedJob = await jobs.execute(recovered);
    assert.equal(completedJob.record.tenant_id, otherTenantId);
    assert.equal((await jobs.runOrReplay(jobId, syntheticPrincipal, queuedInput, "recoverable-fixture")).record.id,
      completedJob.record.id);
    assert.equal(await repository.getTotalConsumedUnits(otherTenantId, "R04-F01"), 1);
    const { supabaseAdmin } = await import("../../src/lib/supabase/admin");
    const { data: row, error } = await supabaseAdmin.from("rj_interview_mock_coach_jobs")
      .select("status,input_json,session_id").eq("id", jobId).single();
    assert.equal(error, null);
    assert.equal(row?.status, "completed");
    assert.equal(row?.input_json, null);
    assert.equal(row?.session_id, completedJob.record.id);
    const pendingInput = { ...queuedInput, candidateName: "Worker-only synthetic job" };
    const backgroundId = await jobs.enqueue(syntheticPrincipal, pendingInput, "worker-only-fixture");
    assert.equal(await jobs.runNext(), true);
    assert.equal((await jobs.runOrReplay(backgroundId, syntheticPrincipal, pendingInput, "worker-only-fixture")).replayed, true);
    assert.equal(await repository.getTotalConsumedUnits(otherTenantId, "R04-F01"), 2);

    const unprivileged = await fetch(dbApi + "/rpc/rj_mock_coach_claim", {
      method: "POST", headers: { authorization: `Bearer ${token("authenticated")}`, "content-type": "application/json" },
      body: JSON.stringify({ p_job_id: jobId, p_lease_seconds: 30 }),
    });
    assert.ok([401, 403, 404].includes(unprivileged.status));
    await unprivileged.body?.cancel();
  });

  await t.test("authenticated dashboard uses actual Next routes and persisted checkpoints", { timeout: 660_000 }, async (dashboardTest) => {
    const origin = process.env.SUPABASE_URL!;
    // Use the real SSR client to establish synthetic cookie storage; no app auth bypass.
    const cookieJar = new Map<string, string>();
    const ssr = createServerClient(origin, process.env.SUPABASE_ANON_KEY!, {
      cookies: {
        getAll: () => [...cookieJar].map(([name, value]) => ({ name, value })),
        setAll: (cookies) => { for (const cookie of cookies) cookieJar.set(cookie.name, cookie.value); },
      },
    });
    const auth = await ssr.auth.setSession({ access_token: authToken, refresh_token: "synthetic-no-refresh" });
    assert.equal(auth.error, null);
    assert.equal(auth.data.user?.id, actorId);
    assert.ok(cookieJar.size > 0);

    const free = createServer();
    free.listen(0, "127.0.0.1");
    await once(free, "listening");
    const port = (free.address() as AddressInfo).port;
    await new Promise<void>((resolve, reject) => free.close(error => error ? reject(error) : resolve()));
    appOrigin = `http://127.0.0.1:${port}`;
    const serverEnv: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1",
      NODE_OPTIONS: "--max-old-space-size=4096",
      NEXT_PUBLIC_APP_URL: appOrigin, NEXT_PUBLIC_SUPABASE_URL: origin, NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
      GEMINI_API_KEY: "build-placeholder", AURAL_POOL_HEALTH_URL: origin + "/fixture-aural-pool-health" };
    // Compile against the same synthetic fixture URL used by the browser, then serve the production build.
    const build = spawn(process.execPath, ["node_modules/next/dist/bin/next", "build"], {
      env: serverEnv, stdio: "inherit",
    });
    try {
      const [code] = await once(build, "exit");
      assert.equal(code, 0, "production build failed");
    } finally {
      if (build.exitCode === null) build.kill("SIGTERM");
    }
    const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)], {
      env: serverEnv, stdio: ["ignore", "pipe", "pipe"],
    });
    // Do not print response bodies or token-bearing request headers.
    child.stdout?.on("data", chunk => process.stdout.write(chunk));
    child.stderr?.on("data", chunk => process.stderr.write(chunk));
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    try {
      let ready = false;
      const deadline = Date.now() + 60_000;
      while (Date.now() < deadline) {
        assert.equal(child.exitCode, null, "Next production server exited");
        try {
          const health = await fetch(appOrigin + "/login", { signal: AbortSignal.timeout(5_000) });
          await health.body?.cancel();
          if (health.ok) { ready = true; break; }
        } catch { /* still starting */ }
        await delay(250);
      }
      assert.ok(ready, "Next production server did not start");

      browser = await chromium.launch({ headless: true });
      const context = await browser.newContext();
      const page = await context.newPage();
      // First establish that unauthenticated access to the actual dashboard is rejected.
      await page.goto(appOrigin + "/interview-studio", { timeout: 45_000 });
      await page.waitForURL("**/login", { timeout: 20_000 });
      const anonymous = await fetch(appOrigin + endpoint + "?id=" + id, {
        headers: { "x-tenant-id": tenantId, "x-actor-id": actorId },
      });
      assert.equal(anonymous.status, 401, "trusted identity cannot be supplied by headers");
      await anonymous.body?.cancel();
      await context.addCookies([...cookieJar].map(([name, value]) => ({ name, value, url: appOrigin })));
      await context.addInitScript(() => localStorage.setItem("aural_onboarding_tour",
        JSON.stringify({ currentStep: 0, completed: true, dismissed: true })));
      await page.goto(appOrigin + "/interview-studio", { timeout: 45_000 });
      const panel = page.getByRole("region", { name: "AI Mock Interview Coach" });
      await panel.waitFor({ state: "visible", timeout: 30_000 });
      await panel.getByLabel("Candidate name").fill("Signed-in synthetic candidate");
      await panel.getByLabel("Target role").fill("Engineer");
      const post = page.waitForResponse(response => response.url().endsWith(endpoint) && response.request().method() === "POST");
      await panel.getByRole("button", { name: "Start interview" }).click();
      const started = await post;
      if (started.status() !== 200) {
        const failure = await started.json().catch(() => null);
        assert.fail("Coach start failed: " + started.status() + " " + (failure?.error?.code ?? "unknown"));
      }
      await panel.getByText("Interview ready.", { exact: true }).waitFor();
      const answers = ["My introduction", "My project reduced latency by 20%.", "I would improve the review."];
      for (const answer of answers) {
        await panel.getByLabel("Your answer").fill(answer);
        const patchResponse = page.waitForResponse(response => response.url().endsWith(endpoint) && response.request().method() === "PATCH");
        await panel.getByRole("button", { name: "Save answer" }).click();
        assert.equal((await patchResponse).status(), 200);
        await panel.getByText("Answer saved.", { exact: true }).waitFor();
      }
      await panel.getByText("Interview complete.", { exact: false }).waitFor();
      await panel.getByText("Checkpoint history (4)", { exact: true }).click();
      for (const answer of answers) await panel.getByText("Saved answer: " + answer, { exact: true }).waitFor();
      const persisted = (await repository.listByTenant(tenantId)).find(row =>
        row.payload_json.candidateName === "Signed-in synthetic candidate");
      assert.ok(persisted);
      assert.equal(persisted.actor_id, actorId);
      assert.equal(persisted.version, 4);
      assert.equal(persisted.payload_json.completed, true);
      assert.equal(persisted.payload_json.degradedMode, false, "configured healthy pool uses normal path");
      assert.deepEqual(persisted.payload_json.checkpoints.slice(1).map(point => point.candidateTurn), answers);
      assert.equal(await repository.getTotalConsumedUnits(tenantId, "R04-F01"), 2);
      const cookies = (await context.cookies(appOrigin)).map(c => c.name + "=" + c.value).join("; ");
      assert.ok(cookies.length > 0);
      await context.close();
      await browser.close();
      browser = undefined;

      await dashboardTest.test("bounded authenticated control-operation and fallback benchmark", { timeout: 60_000 }, async (perfTest) => {
        const headers = { cookie: cookies, "content-type": "application/json" };
        const endpointUrl = appOrigin + endpoint;
        const getUrl = endpointUrl + "?id=" + encodeURIComponent(persisted.id);
        const beforeAuth = authUserLookups;
        const authenticatedRead = await fetch(getUrl, { headers });
        assert.equal(authenticatedRead.status, 200);
        const readBody = await authenticatedRead.json() as { data: { id: string } };
        assert.equal(readBody.data.id, persisted.id);
        assert.ok(!("create_request_fingerprint" in readBody.data));
        assert.equal(authUserLookups - beforeAuth, 1, "route must validate the session once, not twice");
        const denied = await fetch(getUrl + "&workspace=" + otherTenantId, { headers });
        assert.equal(denied.status, 403);
        const missing = await fetch(endpointUrl + "?id=ffffffff-ffff-4fff-bfff-ffffffffffff", { headers });
        assert.equal(missing.status, 404);
        // Measure the full HTTP request including session lookup, tenant lookup and PostgreSQL.
        // This is one production Next process on a shared CI runner, not proof of deployed-pod capacity.
        function processTreeRss(pid: number): number {
          const status = readFileSync(`/proc/${pid}/status`, "utf8");
          const own = Number(/^VmRSS:\s+(\d+)\s+kB/m.exec(status)?.[1] ?? 0) * 1024;
          const children = readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8").trim().split(/\s+/)
            .filter(Boolean).map(Number);
          return own + children.reduce((total, childPid) => {
            try { return total + processTreeRss(childPid); } catch { return total; }
          }, 0);
        }
        assert.ok(child.pid);
        const appPid = child.pid;
        // Exercise the per-pod SLA using authorized sessions and actual committed
        // state. A single tenant intentionally gets only two new tokens/sec.
        const { AiMockInterviewCoachService } = await import("../../core/ai/ai_mock_interview_coach_service");
        const { CreateMockCoachSchema } = await import("../../core/ai/ai_mock_interview_coach_schema");
        const coach = new AiMockInterviewCoachService({ repository });
        const sampleInput = CreateMockCoachSchema.parse(input);
        const targets: { url: string; id: string }[] = [];
        for (let offset = 0; offset < 512; offset += 8) {
          const group = await Promise.all(Array.from({ length: 8 }, async (_, index) => {
            const workspace = "10000000-0000-0000-0000-" + String(offset + index + 1).padStart(12, "0");
            const created = await coach.createSession({
              actorId: loadActor, tenantId: workspace, role: "OWNER",
              permissions: ["core:read", "core:write"], authMethod: "session",
            }, sampleInput, "benchmark-session");
            const id = created.record.id;
            return { url: endpointUrl + "?workspace=" + workspace + "&id=" + id, id };
          }));
          targets.push(...group);
        }
        const loadHeaders = { authorization: "Bearer " + loadToken };
        let cursor = 0;
        let peakRssBytes = processTreeRss(appPid);
        assert.ok(peakRssBytes > 0, "production process RSS unavailable");
        const memorySampler = setInterval(() => {
          try { peakRssBytes = Math.max(peakRssBytes, processTreeRss(appPid)); }
          catch { /* any exited process will also be detected by failed requests */ }
        }, 250);
        async function controlRead(): Promise<number> {
          const began = performance.now();
          const target = targets[cursor++ % targets.length];
          const response = await fetch(target.url, { headers: loadHeaders, signal: AbortSignal.timeout(10_000) });
          assert.equal(response.status, 200);
          const body = await response.json();
          assert.equal(body.data.id, target.id);
          return performance.now() - began;
        }
        async function sample(concurrency: number, durationMs: number) {
          const latencies: number[] = [];
          const start = performance.now();
          const until = start + durationMs;
          // At most 64 loopback-only workers, with a fixed end time and per-request timeout.
          const outcomes = await Promise.allSettled(Array.from({ length: concurrency }, async () => {
            while (performance.now() < until) latencies.push(await controlRead());
          }));
          const failures = outcomes.filter(r => r.status === "rejected");
          assert.equal(failures.length, 0, "one or more synthetic HTTP requests failed");
          const elapsedSeconds = (performance.now() - start) / 1000;
          latencies.sort((a, b) => a - b);
          assert.ok(latencies.length > 0, "no completed control operations");
          return { concurrency, samples: latencies.length,
            p95Ms: latencies[Math.ceil(latencies.length * 0.95) - 1],
            opsPerSecond: latencies.length / elapsedSeconds };
        }
        try {
          await sample(4, 1_000); // warm connections before measuring
          const light = await sample(8, 3_000);
          const loaded = await sample(32, 5_000);
          const saturated = await sample(64, 5_000);

          // Turn the configured aggregate health fixture unavailable without simulating degradation in the request.
          poolHealthy = false;
          await delay(1100);
          const fallbackSamples: number[] = [];
          for (let n = 0; n < 5; n += 1) {
            const fallbackStarted = performance.now();
            const fallback = await fetch(endpointUrl, { method: "POST", signal: AbortSignal.timeout(10_000),
              headers: { ...headers, "idempotency-key": "fixture-fallback-acceptance-" + n },
              body: JSON.stringify({ ...input, simulateDegraded: false, candidateName: "Fallback synthetic candidate " + n }) });
            assert.equal(fallback.status, 201);
            const fallbackResult = await fallback.json();
            fallbackSamples.push(performance.now() - fallbackStarted);
            assert.equal(fallbackResult.data.status, "DEGRADED");
            assert.equal(fallbackResult.data.payload_json.degradedMode, true);
            assert.match(fallbackResult.data.payload_json.checkpoints[0].coachPrompt, /Deterministic Fallback/);
          }
          const fallbackMs = Math.max(...fallbackSamples);
          peakRssBytes = Math.max(peakRssBytes, processTreeRss(appPid));
          const eligible = [light, loaded, saturated].filter(run => run.p95Ms < 180);
          const bestEligibleOps = Math.max(0, ...eligible.map(run => run.opsPerSecond));
          const metrics = { scope: "CI production Next process; synthetic auth; loopback DB; read-only control load",
            light, loaded, saturated, fallbackSamples, fallbackMs, peakRssBytes, bestEligibleOps,
            targets: { p95Ms: 180, opsPerSecond: 500, fallbackMs: 500, maxRssBytes: 1_200_000_000 } };
          perfTest.diagnostic("R04-F01 acceptance metrics: " + JSON.stringify(metrics));
          poolHealthy = true;
          await delay(1100);
          const recovered = await fetch(endpointUrl, { method: "POST", signal: AbortSignal.timeout(10_000),
            headers: { ...headers, "idempotency-key": "fixture-health-recovery" },
            body: JSON.stringify({ ...input, candidateName: "Recovered synthetic candidate" }) });
          assert.equal(recovered.status, 201);
          const recovery = await recovered.json();
          assert.equal(recovery.data.payload_json.degradedMode, false);
          assert.equal(await repository.getTotalConsumedUnits(tenantId, "R04-F01"), 8);
          // Fail explicitly rather than declaring a performance target satisfied by a fixture pass.
          const unmet = [
            light.p95Ms >= 180 ? "control P95" : null,
            bestEligibleOps < 500 ? "500 ops/sec below 180ms P95" : null,
            fallbackMs >= 500 ? "deterministic fallback (max of five requests)" : null,
            peakRssBytes > 1_200_000_000 ? "production process RSS" : null,
          ].filter(Boolean);
          assert.deepEqual(unmet, [], "CI fixture performance targets not met; see measured metrics");
        } finally {
          clearInterval(memorySampler);
        }
      });
    } finally {
      await browser?.close();
      if (child.exitCode === null) {
        child.kill("SIGTERM");
        await Promise.race([once(child, "exit"), delay(5_000)]);
        if (child.exitCode === null) child.kill("SIGKILL");
      }
    }
  });

});
