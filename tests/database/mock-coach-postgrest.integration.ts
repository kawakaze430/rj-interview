import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer, request } from "node:http";
import { once } from "node:events";
import test from "node:test";
import type { AddressInfo } from "node:net";
import type { AuthenticatedPrincipal } from "../../src/lib/server-auth-guard";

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

test("coach repository commits once through a local PostgREST and PostgreSQL", { timeout: 30_000 }, async (t) => {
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
  const { AiMockInterviewCoachService } = await import("../../core/ai/ai_mock_interview_coach_service");
  const repository = createMockCoachSupabaseRepository();
  const service = new AiMockInterviewCoachService({ repository });
  const principal: AuthenticatedPrincipal = {
    tenantId, actorId, role: "OWNER", permissions: ["core:read", "core:write"], authMethod: "api_key",
  };
  const input = { candidateName: "Synthetic candidate", targetRole: "Engineer", difficulty: "mid" as const,
    simulateDegraded: false, stages: [{ id: "intro", stageType: "intro" as const,
      promptTemplate: "Describe a project", dependsOn: [], timeBudgetSec: 300 }] };
  const key = "postgrest-coach-race";
  const result = await Promise.all(Array.from({ length: 6 }, () => service.createSession(principal, input, key)));
  const id = result[0].record.id;
  assert.equal(result.filter(({ replayed }) => !replayed).length, 1);
  assert.ok(result.every(({ record }) => record.id === id));
  assert.equal(await repository.getTotalConsumedUnits(tenantId, "R04-F01"), 1);
  assert.equal((await repository.listByTenant(tenantId)).length, 1);
  await assert.rejects(service.createSession(principal, { ...input, targetRole: "Analyst" }, key),
    { status: 409, code: "IDEMPOTENCY_CONFLICT" });
  await assert.rejects(service.getById({ ...principal, tenantId: otherTenantId }, id), { status: 404 });
  const edited = await service.advanceCheckpoint(principal, { id, expectedVersion: 1,
    candidateTurn: "I measured a 20% improvement.", simulateDegraded: false });
  assert.equal(edited.record.version, 2);
  assert.equal((await service.createSession(principal, input, key)).record.version, 2);
  assert.equal(await repository.getTotalConsumedUnits(tenantId, "R04-F01"), 1);

  const refused = await fetch(dbApi + "/rpc/rj_interview_core_insert_with_usage", {
    method: "POST",
    headers: { authorization: `Bearer ${token("authenticated")}`, "content-type": "application/json" },
    body: JSON.stringify({ p_table_name: "rj_interview_core_f01_state_f01", p_state: {},
      p_units: 1, p_event_type: "fixture", p_request_fingerprint: "fixture" }),
  });
  assert.ok([401, 403, 404].includes(refused.status), `Expected permission refusal; received ${refused.status}`);
});
