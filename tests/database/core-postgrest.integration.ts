import { calibrationClip } from "./calibration-clip";
import { readdirSync } from "node:fs";
import { exercise, user } from "./review-fixture";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { createServerClient } from "@supabase/ssr";
import { createServer, request } from "node:http";
import { once } from "node:events";
import test from "node:test";
import type { AddressInfo } from "node:net";

const dbApi = "http://127.0.0.1:3311";
const jwtSecret = process.env.CORE_FIXTURE_JWT_SECRET;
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

test("Studio with real PostgreSQL, PostgREST and signed sessions", { timeout: 720_000 }, async (t) => {
  const authToken = token("authenticated");
  const identities = new Map([201, 202, 203, 204, 205, 206, 207, 208, 209, 210, 211]
    .map(n => ["Bearer " + (n === 201 ? authToken : token("authenticated", user(n))), user(n)] as const));
  const authUser = { id: actorId, aud: "authenticated", role: "authenticated", email: "core-fixture@example.test",
    app_metadata: { provider: "email", providers: ["email"] }, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };
  const mediaTicket=randomUUID();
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
      const valid = identities.get(incoming.headers.authorization ?? "");
      outgoing.writeHead(valid ? 200 : 401, { "content-type": "application/json" });
      const app_metadata=valid && [actorId,user(204),user(206)].includes(valid)
        ? {provider:"sso:fixture",providers:["sso:fixture"]} : authUser.app_metadata;
      outgoing.end(JSON.stringify(valid ? { ...authUser, app_metadata, id: valid } : { message: "Invalid synthetic session" }));
      return;
    }
    const vault="/storage/v1/object/sign/calibration-vault/"+tenantId+"/mock-a.mp4";
    if(path===vault && incoming.method==="POST"){
      let raw="";
      incoming.setEncoding("utf8");
      incoming.on("data",chunk=>{raw+=chunk;});
      incoming.on("end",()=>{
        if(JSON.parse(raw).expiresIn!==60 || incoming.headers.authorization!=="Bearer "+process.env.SUPABASE_SERVICE_ROLE_KEY){
          outgoing.writeHead(403).end();return;
        }
        outgoing.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({
          signedURL:vault.slice("/storage/v1".length)+"?token="+mediaTicket
        }));
      });
      return;
    }
    if(path===vault+"?token="+mediaTicket && incoming.method==="GET"){
      const size=calibrationClip.length;
      const range=/^bytes=(\d+)-(\d*)$/.exec(incoming.headers.range??"");
      const start=range?Number(range[1]):0,end=range?.[2]?Math.min(Number(range[2]),size-1):size-1;
      if(start>end){outgoing.writeHead(416).end();return;}
      outgoing.writeHead(range?206:200,{"content-type":"video/mp4","cache-control":"no-store",
        "accept-ranges":"bytes","content-length":end-start+1,
        ...(range?{"content-range":"bytes "+start+"-"+end+"/"+size}:{})}).end(calibrationClip.subarray(start,end+1));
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
  process.env.SUPABASE_ANON_KEY = "core-fixture-anon-key";

  const { CORE_STATE_TABLES, createAtomicUsageStateRepository, listPersonalActivity } =
    await import("../../core/shared/supabase_state_repository");
  const { TenantTokenBucketLimiter, TenantCircuitBreaker } = await import("../../core/shared/production_kernel");
  const table = CORE_STATE_TABLES[70];
  const repo = createAtomicUsageStateRepository(table);
  const principal = { actorId, tenantId };
  const state = {
    id: "activity_" + randomUUID(), tenant_id: tenantId, actor_id: actorId,
    idempotency_key: "http-create", status: "COMPLETED" as const,
    payload_json: { title: "needle_http" }, audit_checksum: "test-integrity",
  };
  await t.test("23505 replay checks the original actor and payload after a competing edit", async () => {
    const winners = await Promise.all(Array.from({ length: 5 }, () => repo.insert({
      ...state, id: "record_" + randomUUID(),
    })));
    const id = winners[0].id;
    assert.ok(winners.every(row => row.id === id && !("create_request_fingerprint" in row)));
    const edit = { id, tenantId, expectedVersion: 1, status: "RUNNING" as const,
      payload_json: { title: "needle_after_update" }, audit_checksum: "update" };
    const changes = await Promise.all([repo.updateWithOptimisticLock(edit), repo.updateWithOptimisticLock(edit)]);
    assert.equal(changes.filter(Boolean).length, 1);
    assert.equal((await repo.insert(state)).version, 2);
    await assert.rejects(repo.insert({ ...state, payload_json: {} }), { status: 409 });
    await assert.rejects(repo.insert({ ...state, actor_id: "00000000-0000-0000-0000-000000000203" }), { status: 409 });
    const found = await repo.listByTenant(tenantId, 1, { status: "RUNNING", search: "needle_after_update" });
    assert.equal(found[0]?.id, id);
    assert.ok(!("create_request_fingerprint" in found[0]));
    assert.equal((await repo.listByTenant(otherTenantId)).length, 0);
  });
  await t.test("only one metered insert wins, duplicate charges and viewer writes are rejected", async () => {
    const usage = { units: 3, eventType: "http.create", requestFingerprint: "http-create-input" };
    const input = { ...state, idempotency_key: "atomic-http" };
    const before = await repo.getTotalConsumedUnits(tenantId, "R04-F71");
    const writes = await Promise.all(Array.from({ length: 4 }, () =>
      repo.insertWithUsage({ ...input, id: "record_" + randomUUID() }, usage)));
    assert.equal(writes.filter(result => !result.replayed).length, 1);
    assert.equal(new Set(writes.map(result => result.row.id)).size, 1);
    assert.equal(await repo.getTotalConsumedUnits(tenantId, "R04-F71"), before + 3);
    await assert.rejects(repo.insertWithUsage(input, { ...usage, units: 4 }), { status: 409 });
    await assert.rejects(repo.insertWithUsage({ ...input, actor_id: "00000000-0000-0000-0000-000000000203" }, usage),
      { status: 403 });
  });
  await t.test("user JWTs see only their own activity projection with current membership", async () => {
    const items = await listPersonalActivity(table, principal, authToken);
    assert.equal(items.length, 3);
    assert.deepEqual(Object.keys(items[0]).sort(), ["id", "status", "updated_at", "version"]);
    for (const suffix of ["202", "203"]) {
      const jwt = token("authenticated", actorId.slice(0, -3) + suffix);
      assert.deepEqual(await listPersonalActivity(table, principal, jwt), []);
    }
    const forbidden = await fetch(dbApi + "/" + table + "?select=payload_json", {
      headers: { authorization: "Bearer " + authToken },
    });
    assert.equal(forbidden.status, 403);
    await forbidden.body?.cancel();
  });
  await t.test("independent clients share rate and failure state, isolated by tenant", async () => {
    const bucket = () => TenantTokenBucketLimiter.shared("http.rate", 1, 0.01);
    assert.equal((await bucket().consume(tenantId)).allowed, true);
    assert.equal((await bucket().consume(tenantId)).allowed, false);
    assert.equal((await bucket().consume(otherTenantId)).allowed, true);
    const circuit = () => TenantCircuitBreaker.shared("http.provider");
    for (let i = 0; i < 5; i++) {
      await assert.rejects(circuit().run(tenantId, async () => { throw new Error("provider offline"); }), /offline/);
    }
    await assert.rejects(circuit().run(tenantId, async () => true), { code: "CIRCUIT_OPEN" });
    assert.equal(await circuit().run(otherTenantId, async () => true), true);
  });

  await t.test("production dashboard reads real activity with a verified session", { timeout: 660_000 }, async (dashboard) => {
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
    process.env.RJ_R03_OUTCOMES_SECRET = randomUUID();
    const serverEnv: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1",
      NODE_OPTIONS: "--max-old-space-size=4096",
      RJ_MOBILITY_SSO_PROVIDER:"sso:fixture",
      NEXT_PUBLIC_SUPABASE_URL: origin, NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
      RJ_INTERVIEW_SIGNING_SECRET: randomUUID(), GEMINI_API_KEY: "build-placeholder" };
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
    const {driftReceiver}=await import("./drift-receiver");
    Object.assign(serverEnv,await driftReceiver(dashboard));
    const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)], {
      env: {...serverEnv,...await (await import("./role-receiver")).roleReceiver(dashboard,serverEnv.NODE_EXTRA_CA_CERTS)},
      stdio: ["ignore", "pipe", "pipe"],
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
      const anonymous = await fetch(appOrigin + "/api/v2/rj_interview/studio-activity?feature=R04-F01", {
        headers: { "x-tenant-id": tenantId, "x-actor-id": actorId },
      });
      assert.equal(anonymous.status, 401, "trusted identity cannot be supplied by headers");
      await anonymous.body?.cancel();
      await context.addCookies([...cookieJar].map(([name, value]) => ({ name, value, url: appOrigin })));
      await context.addInitScript(() => localStorage.setItem("aural_onboarding_tour",
        JSON.stringify({ currentStep: 0, completed: true, dismissed: true })));
      await page.goto(appOrigin + "/interview-studio", { timeout: 45_000 });

      const panel = page.getByRole("region", { name: "My activity" });
      const response = page.waitForResponse(r => r.url().includes("/studio-activity?feature=R04-F01"));
      await panel.getByRole("button", { name: "View my activity" }).click();
      const activity = await response;
      assert.equal(activity.status(), 200);
      assert.equal(activity.headers()["cache-control"], "no-store");
      const rows = (await activity.json()).items;
      assert.ok(rows.length > 0);
      await panel.getByText(rows[0].id, { exact: true }).waitFor();
      await page.getByRole("button", { name: /^R04-F02:/ }).click();
      await panel.getByText(rows[0].id, { exact: true }).waitFor({ state: "detached" });
      for (const file of readdirSync("tests/database/review").filter(name => /^f[0-9]+\.ts$/.test(name)).sort()) {
        const { scenario } = await import("./review/" + file);
        await dashboard.test(file + " authenticated route, contention, replay and browser recovery", async () => {
          await exercise(scenario, page, appOrigin, identities);
        });
      }
      await context.close();
    } finally {
      await browser?.close();
      child.kill("SIGTERM");
    }
  });
});
