import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { spawn } from "node:child_process";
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
    role, sub: subject, aud: "authenticated", exp: Math.floor(Date.now() / 1000) + 600,
  });
  return unsigned + "." + createHmac("sha256", jwtSecret).update(unsigned).digest("base64url");
}

test("coach HTTP handlers commit once through local PostgREST and PostgreSQL", { timeout: 240_000 }, async (t) => {
  const authToken = token("authenticated");
  const authUser = { id: actorId, aud: "authenticated", role: "authenticated", email: "coach-fixture@example.test",
    app_metadata: { provider: "email", providers: ["email"] }, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };
  let appOrigin = "";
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
    if (path === "/auth/v1/user" && incoming.method === "GET") {
      const valid = incoming.headers.authorization === "Bearer " + authToken;
      outgoing.writeHead(valid ? 200 : 401, { "content-type": "application/json" });
      outgoing.end(JSON.stringify(valid ? authUser : { message: "Invalid synthetic session" }));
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
    "../../src/app/api/v2/rj_interview/ai-mock-interview-coach/route"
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
  assert.equal(responses.filter(({ status }) => status === 201).length, 1);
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

  await t.test("authenticated dashboard uses actual Next routes and persisted checkpoints", { timeout: 180_000 }, async () => {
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
    const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", String(port)], {
      env: { ...process.env, NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1",
        NEXT_PUBLIC_SUPABASE_URL: origin, NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
        GEMINI_API_KEY: "build-placeholder" }, stdio: ["ignore", "pipe", "pipe"],
    });
    // Do not print response bodies or token-bearing request headers.
    child.stdout?.on("data", chunk => process.stdout.write(chunk));
    child.stderr?.on("data", chunk => process.stderr.write(chunk));
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    try {
      let ready = false;
      const deadline = Date.now() + 60_000;
      while (Date.now() < deadline) {
        assert.equal(child.exitCode, null, "Next development server exited");
        try {
          const health = await fetch(appOrigin + "/login", { signal: AbortSignal.timeout(5_000) });
          await health.body?.cancel();
          if (health.ok) { ready = true; break; }
        } catch { /* still starting */ }
        await delay(250);
      }
      assert.ok(ready, "Next development server did not start");

      browser = await chromium.launch({ headless: true });
      const context = await browser.newContext();
      const page = await context.newPage();
      // First establish that unauthenticated access to the actual dashboard is rejected.
      await page.goto(appOrigin + "/interview-studio", { timeout: 45_000 });
      await page.waitForURL("**/login", { timeout: 20_000 });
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
      assert.equal((await post).status(), 200);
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
      assert.deepEqual(persisted.payload_json.checkpoints.slice(1).map(point => point.candidateTurn), answers);
      assert.equal(await repository.getTotalConsumedUnits(tenantId, "R04-F01"), 2);
      await context.close();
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
