import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { receipts } from "../drift-receiver";
import { computeSha256Hex } from "../../../core/shared/production_kernel";
import { user,type Scenario } from "../review-fixture";

const observations = Array.from({ length: 50 },(_,i) => ({ token: String(i).padStart(64,"0"), score: 54, passed: true, consent: true, exposures:i,vector:{R001:54},questions:{Q0001:35} }));
const create = { cohort: randomUUID(), baselineRevision: randomUUID(), baselineMean: 50, baselineSD: 10,
  rubric:{R001:{mean:50,sd:10}},department: "D002", geography: "EMEA", observations };
let endpoint:string,owner:string;
async function send(suffix:string,body:object,status:number) {
  const res=await fetch(endpoint+suffix,{method:"POST",headers:{authorization:owner,
    "Content-Type":"application/json","Idempotency-Key":randomUUID()},body:JSON.stringify(body)});
  assert.equal(res.status,status);
  assert.equal(res.headers.get("cache-control"),"no-store");
  const json=await res.json();
  assert.doesNotMatch(JSON.stringify(json),/fingerprints|members|token|@/i);
  return json.data;
}
export const scenario: Scenario = {
  feature: 78, page: "mobility-ai", endpoint: "longitudinal-talent-graph-outcome-calibration", create,
  different: { ...create, cohort: randomUUID() },
  async prepare(origin,auth){
    owner=auth(201);
    endpoint=origin+"/api/v2/rj_interview/longitudinal-talent-graph-outcome-calibration";
  },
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
    const key=computeSha256Hex([user(101),create.cohort]);
    const verify=async(revision:number,alert:string,bi:string)=>{
      assert.deepEqual(await send("/compare",{action:"deliver",id},200),{R07:true,R37:true});
      assert.ok(receipts.has("R07:"+key+":"+revision+":"+alert));
      assert.ok(receipts.has("R37:"+key+":"+revision+":"+bi));
    };
    await verify(1,"ALERT","REPLACE");
    await send("",{...create,cohort:randomUUID()},409);
    const other=await send("",{...create,cohort:randomUUID(),geography:"APAC",
      observations:observations.map((row,index)=>({...row,token:String(100+index).padStart(64,"0"),
        score:50,vector:{R001:50},questions:{Q0001:0}}))},201);
    const comparison={action:"compare",ids:[id,other.id]};
    const result=await send("/compare",comparison,200);
    assert.equal(result.windows[1].geography,"APAC");
    assert.equal(result.changes[0].dimensions[0].driftDelta,-0.4);
    const edit = { id, expectedVersion: 1, action: "exclude", token: observations[0].token };
    const next = await call(201,"PATCH",200,edit);
    assert.deepEqual(next.payload_json,{ suppressed: true, revision: 1 });
    await verify(2,"RETRACT","RETRACT");
    assert.deepEqual(await send("/compare",comparison,200),{suppressed:true});
    await call(201,"PATCH",409,edit);
    const backfill = await call(201,"PATCH",200,{ id, expectedVersion: 2, action: "backfill", revision: 2,
      baselineRevision: create.baselineRevision, observations });
    assert.equal(backfill.payload_json.suppressed,true);
    assert.equal((await queue()).length,6);
  },
};
