import { received } from "../role-receiver";
import { computeSha256Hex } from "../../../core/shared/production_kernel";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { user, type Scenario } from "../review-fixture";

let endpoint = "";
let managerAuth = "",ownerAuth="";
const create = { employeeId: user(204), manager: user(206), assessment: randomUUID(),
  skillAssessments: [{ skillName: "Cloud", verifiedScore: 98, targetThreshold: 70 }] };
export const scenario: Scenario = {
  feature: 76, page: "mobility-ai", endpoint: "internal-mobility-workforce-skills-verification", create,
  different: { ...create, assessment: randomUUID() },
  async prepare(origin,auth) {
    endpoint = origin + "/api/v2/rj_interview/internal-mobility-workforce-skills-verification/verify";
    managerAuth = auth(206);
    ownerAuth=auth(201);
    const {supabaseAdmin:db}=await import("@/lib/supabase/admin");
    assert.ifError((await db.from("rj_mobility_sources").insert({workspace:user(101),assessment:create.assessment,
      employee:create.employeeId,manager:create.manager,scores:create.skillAssessments,sso_verified:true,
      vacancies:[],expires_at:new Date(Date.now()+3600000).toISOString()})).error);
  },
  async exercise(call,id) {
    const {supabaseAdmin:db}=await import("@/lib/supabase/admin");
    const sync=async(expected:boolean)=>{
      const r=await fetch(endpoint.replace(/verify$/,"graph"),{method:"POST",headers:{
        authorization:ownerAuth,"Content-Type":"application/json"},body:JSON.stringify({workspace:user(101)})});
      assert.equal(r.status,200);
      const ref=computeSha256Hex([user(101),create.assessment]);
      assert.equal(received.get(ref)?.active,expected);
    };
    const grant=async()=> {
      const {data,error}=await db.rpc("rj_shared_skill",{p_org:user(101),p_ref:create.assessment});
      assert.ifError(error);
      return data;
    };
    assert.equal(await grant(),null);
    await call(201,"POST",409,{...create,manager:user(207)});
    await call(201,"POST",409,{...create,skillAssessments:[{...create.skillAssessments[0],verifiedScore:100}]});
    const read = () => call(206,"GET",404,undefined,"?id=" + id);
    await read();
    await call(204,"PATCH",200,{ id, action: "accept", expectedVersion: 1 });
    await call(204,"PATCH",409,{ id, action: "share", expectedVersion: 1 });
    await call(204,"PATCH",200,{ id, action: "share", expectedVersion: 2 });
    const manager = await call(206,"GET",200,undefined,"?id=" + id);
    assert.deepEqual(Object.keys(manager.payload_json),["badge"]);
    const signed = manager.payload_json.badge as { signature: string };
    const verify = async (signature: string, status: number) => {
      const response = await fetch(endpoint, { method: "POST",
        headers: { authorization: managerAuth, "Content-Type": "application/json" }, body: JSON.stringify({ id, signature }) });
      assert.equal(response.status,status);
      const receipt = await response.json();
      assert.equal(receipt.valid, status === 200);
      if (status !== 200) assert.ok(!("claim" in receipt));
    };
    await verify(signed.signature,200);
    await sync(true);
    assert.equal((await grant()).badge.signature,signed.signature);
    const changeManager=(n:number)=>db.from("rj_mobility_sources").update({manager:user(n)}).eq("assessment",create.assessment);
    assert.ifError((await changeManager(207)).error);
    await verify(signed.signature,403);
    await sync(false);
    assert.equal(await grant(),null);
    assert.ifError((await changeManager(206)).error);
    await verify("0".repeat(64),403);
    await call(206,"PATCH",403,{ id, action: "hide", expectedVersion: 3 });
    await call(204,"PATCH",200,{ id, action: "hide", expectedVersion: 3 });
    await read();
    await verify(signed.signature,404);
    await sync(false);
    assert.equal(await grant(),null);
    const events=await db.from("rj_skill_events").select("sequence").eq("assessment",create.assessment);
    assert.ifError(events.error);
    assert.ok((events.data?.length??0)>=2);
    await call(204,"PATCH",200,{ id, action: "revoke", expectedVersion: 4 });
    await sync(false);
    await read();
  },
};
