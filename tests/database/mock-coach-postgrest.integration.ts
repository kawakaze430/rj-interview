import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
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

function token(role: "service_role" | "authenticated") {
  assert.ok(jwtSecret);
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = encode({ alg: "HS256", typ: "JWT" }) + "." + encode({
    role, sub: actorId, exp: Math.floor(Date.now() / 1000) + 300,
  });
  return unsigned + "." + createHmac("sha256", jwtSecret).update(unsigned).digest("base64url");
}

test("coach HTTP handlers commit once through local PostgREST and PostgreSQL", { timeout: 30_000 }, async (t) => {
  const proxy = createServer((incoming, outgoing) => {
    const path = incoming.url;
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
});
