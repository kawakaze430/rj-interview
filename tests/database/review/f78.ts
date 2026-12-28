import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Scenario } from "../review-fixture";

const observations = Array.from({ length: 50 },(_,i) => ({ token: String(i).padStart(64,"0"), score: 54, passed: true, consent: true, exposures:i,vector:{R001:54},questions:{Q0001:35} }));
const create = { cohort: randomUUID(), baselineRevision: randomUUID(), baselineMean: 50, baselineSD: 10,
  rubric:{R001:{mean:50,sd:10}},department: "D002", geography: "EMEA", observations };
export const scenario: Scenario = {
  feature: 78, page: "mobility-ai", endpoint: "longitudinal-talent-graph-outcome-calibration", create,
  different: { ...create, cohort: randomUUID() },
  async exercise(call,id) {
    const row = await call(201,"GET",200,undefined,"?id="+id);
    assert.equal(row.payload_json.driftAlert,true);
    const dimensions=row.payload_json.dimensions as {code:string;driftAlert:boolean}[];
    assert.equal(dimensions[0].driftAlert,true);
    assert.doesNotMatch(JSON.stringify(row),/token|fingerprint|members/);
    const {supabaseAdmin:db}=await import("@/lib/supabase/admin");
    const queue=async()=>{
      const result=await db.from("rj_drift_outbox").select("revision,destination").eq("record_id",id);
      assert.ifError(result.error);
      return result.data??[];
    };
    assert.equal((await queue()).length,2);
    const edit = { id, expectedVersion: 1, action: "exclude", token: observations[0].token };
    const next = await call(201,"PATCH",200,edit);
    assert.deepEqual(next.payload_json,{ suppressed: true, revision: 1 });
    await call(201,"PATCH",409,edit);
    const backfill = await call(201,"PATCH",200,{ id, expectedVersion: 2, action: "backfill", revision: 2,
      baselineRevision: create.baselineRevision, observations });
    assert.equal(backfill.payload_json.suppressed,true);
    assert.equal((await queue()).length,6);
  },
};
