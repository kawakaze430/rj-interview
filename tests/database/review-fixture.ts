import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { Page } from "playwright";
import { createAtomicUsageStateRepository, CORE_STATE_TABLES } from "../../core/shared/supabase_state_repository";

export const user = (n: number) => "00000000-0000-0000-0000-000000000" + n;
type Body = Record<string, unknown>;
type Invoke = (actor: number, method: string, status: number, body?: Body, suffix?: string) => Promise<{
  id: string; version: number; payload_json: Body;
}>;
export interface Scenario {
  feature: number;
  page: string;
  endpoint: string;
  create: Body;
  different: Body;
  units?: number;
  prepare?: (origin: string, auth: (n: number) => string) => Promise<void>;
  exercise: (call: Invoke, id: string, page: Page) => Promise<void>;
}

export async function exercise(s: Scenario, page: Page, origin: string, identities: Map<string, string>) {
  const { supabaseAdmin } = await import("@/lib/supabase/admin");
  const feature = "R04-F" + s.feature;
  const endpoint = origin + "/api/v2/rj_interview/" + s.endpoint;
  const repo = createAtomicUsageStateRepository(CORE_STATE_TABLES[s.feature - 1]);
  const auth = (n: number) => {
    const pair = [...identities].find(([, id]) => id === user(n));
    assert.ok(pair);
    return pair[0];
  };
  // These scenarios all share one real admission bucket. Leave room for both
  // competing writes and browser requests without disabling admission in CI.
  const budget = await supabaseAdmin.from("rj_interview_tenant_rate_buckets")
    .select("tokens,refilled_at").eq("tenant_id",user(101)).eq("scope","studio.api").maybeSingle();
  assert.ifError(budget.error);
  if (budget.data) {
    const elapsed = Date.now() - Date.parse(budget.data.refilled_at);
    const wait = ((s.prepare ? 46 : 30) - Number(budget.data.tokens)) * 500 - elapsed;
    if (wait > 0) await delay(Math.ceil(wait));
  }
  await s.prepare?.(origin, auth);
  const key = randomUUID();
  const send = async (n: number, method: string, body?: Body, suffix = "", requestKey = key) => {
    for (let attempt = 0; attempt < 6; attempt++) {
      const r = await fetch(endpoint + suffix, { method, headers: {
        authorization: auth(n), "Content-Type": "application/json", "Idempotency-Key": requestKey,
        Accept: "text/event-stream, application/json",
      }, body: body && JSON.stringify(body) });
      const json = await r.json();
      if (r.status === 429) { await delay(1000); continue; }
      assert.equal(r.headers.get("cache-control"), "no-store");
      assert.ok(!JSON.stringify(json).includes("create_request_fingerprint"));
      if (json.event) assert.deepEqual(Object.keys(json.event.data).sort(), ["id","version"]);
      return { status: r.status, json };
    }
    throw new Error("Admission failed to recover.");
  };
  const call: Invoke = async (actor, method, status, body, suffix) => {
    const result = await send(actor, method, body, suffix);
    assert.equal(result.status, status, feature + " " + method + " " + JSON.stringify(result.json.error));
    return result.json.data;
  };
  const balance = () => repo.getTotalConsumedUnits(user(101), feature);
  const before = await balance();
  await call(203, "POST", 403, s.create);
  const creates = await Promise.all(Array.from({ length: 4 }, () => send(201, "POST", s.create)));
  assert.deepEqual(creates.map(v => v.status).sort(), [200,200,200,201], feature + " concurrent creates");
  const id: string = creates[0].json.data.id;
  assert.ok(creates.every(result => result.json.data.id === id));
  // A distinct request key cannot claim an existing business object or charge twice.
  const collision = await send(201, "POST", s.create, "", randomUUID());
  assert.equal(collision.status, 409);
  assert.ok(!collision.json.data);
  await call(201, "POST", 409, s.different);
  assert.equal(await balance(), before + (s.units ?? 1));
  await call(202, "GET", 404, undefined, "?id=" + id);
  await call(211, "GET", 404, undefined, "?id=" + id);
  const changeRole = async (role: string) => {
    const { error } = await supabaseAdmin.from("organization_members").update({ role }).eq("userId", user(201));
    assert.ifError(error);
  };
  await changeRole("VIEWER");
  try { await call(201, "GET", 403, undefined, "?id=" + id); }
  finally { await changeRole("OWNER"); }
  await s.exercise(call, id, page);
  await page.goto(origin + "/interview-studio/" + s.page);
  await page.getByRole("button", { name: new RegExp("^" + feature + ":") }).click();
  const panel = page.getByRole("region", { name: "Review workspace" });
  const record = panel.locator("details").filter({ hasText: id });
  await record.waitFor();
  if (s.feature === 44) {
    const elapsed = await record.evaluate(async el => {
      const start = performance.now();
      el.querySelector("summary")!.click();
      await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
      if (el.querySelectorAll("article").length !== 5 || el.querySelectorAll("blockquote").length !== 10)
        throw new Error("Missing rounds or evidence");
      return performance.now()-start;
    });
    assert.ok(elapsed < 400, "Five-round packet render took " + elapsed + "ms");
  } else await record.locator("summary").click();
  await record.locator("pre").waitFor();
  if(s.feature===58){
    await record.getByRole("img",{name:/Evidence and target/}).waitFor();
    assert.equal(await record.locator("svg circle").count(),3);
    const response=await page.request.post(endpoint+"/agreement",{ data:{ ids:[id] },
      headers:{Authorization:auth(201)} });
    assert.equal(response.status(),200);
    assert.equal((await response.json()).data.rate,1);
  }
  assert.ok((await record.locator("pre").innerText()).length > 2);
  await page.reload();
  await page.getByRole("button", { name: new RegExp("^" + feature + ":") }).click();
  await record.waitFor();
  await page.route(endpoint + "*", route => route.fulfill({ status: 503, json: { error: { message: "Test outage" } } }), { times: 1 });
  await panel.getByText("Reload records").click();
  await panel.getByText("Test outage").waitFor();
  await panel.getByText("Reload records").click();
  await record.waitFor();
  await page.route(endpoint + "*", route => route.continue({ headers: { ...route.request().headers(), authorization: auth(202) } }));
  await panel.getByText("Reload records").click();
  await panel.getByText("No records yet.").waitFor();
  assert.equal(await record.count(), 0);
  await page.unroute(endpoint + "*");
}
