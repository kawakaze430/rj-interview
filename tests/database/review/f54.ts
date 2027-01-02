import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { user, type Scenario } from "../review-fixture";

const create = { packKey: "pack", prompt: "rubric", HR: user(206), LEGAL: user(207), BAR_RAISER: user(208) };
export const scenario: Scenario = {
  feature: 54, page: "governance", endpoint: "assessment-pack-governance-legal-sign-off",
  create, different: { ...create, prompt: "revised" },
  async exercise(call,id) {
    const { supabaseAdmin: db } = await import("@/lib/supabase/admin");
    const projectId = randomUUID(), interviewId = randomUUID();
    assert.ifError((await db.from("projects").insert({ id:projectId,organizationId:user(101) })).error);
    assert.ifError((await db.from("interviews").insert({ id:interviewId,projectId,title:"Original",isActive:false })).error);
    const grant = (actor: number, authority: string, revision: number, expires: string | null) =>
      db.rpc("rj_record_pack_role",{ p_workspace:user(101),p_approver:user(actor),p_authority:authority,
        p_revision:revision,p_expires:expires });
    const expiry = new Date(Date.now()+600000).toISOString();
    assert.ifError((await grant(206,"HR",1,expiry)).error);
    assert.ifError((await grant(208,"BAR_RAISER",1,expiry)).error);
    assert.ifError((await grant(207,"HR",1,expiry)).error);
    const bind = { id, expectedVersion:1, action:"bind",interviewId };
    await call(201,"PATCH",409,bind);
    assert.ifError((await grant(207,"LEGAL",1,new Date(Date.now()-10000).toISOString())).error);
    await call(201,"PATCH",409,bind);
    assert.ifError((await grant(207,"LEGAL",2,expiry)).error);
    assert.ifError((await grant(207,"LEGAL",2,expiry)).error);
    await call(201,"PATCH",200,bind);
    const publish = () => db.from("interviews").update({ isActive:true }).eq("id",interviewId);
    const dispatch = () => db.from("sessions").insert({id:randomUUID(),interviewId});
    assert.equal((await publish()).error?.code,"P0409");
    assert.equal((await dispatch()).error?.code,"P0409");
    const { digest } = (await call(206,"GET",200,undefined,"?id=" + id)).payload_json;
    await call(201,"PATCH",409,{ id, expectedVersion: 2, action: "publish" });
    for (const n of [206,207,208]) {
      await call(n,"PATCH",200,{ id, expectedVersion: n-204, action: "approve", digest });
    }
    await call(201,"PATCH",409,{ id, expectedVersion: 4, action: "publish" });
    const approved = await call(201,"PATCH",200,{ id, expectedVersion: 5, action: "publish" });
    assert.equal(approved.payload_json.published, true);
    assert.ifError((await publish()).error);
    assert.ifError((await dispatch()).error);
    assert.equal((await db.from("interviews").update({title:"Changed"}).eq("id",interviewId)).error?.code,"P0409");
    assert.equal((await db.from("questions").insert({id:randomUUID(),interviewId,text:"Changed"})).error?.code,"P0409");
    const role = (role: string) => db.from("organization_members").update({role}).eq("userId",user(206));
    assert.ifError((await role("MEMBER")).error);
    try { assert.equal((await dispatch()).error?.code,"P0409"); }
    finally { assert.ifError((await role("ADMIN")).error); }
    await call(201,"PATCH",200,{ id, expectedVersion: 6, action: "execute", digest, run: randomUUID() });
    assert.ifError((await grant(207,"LEGAL",3,null)).error);
    assert.equal((await grant(207,"LEGAL",2,expiry)).error?.code,"P0409");
    assert.equal((await dispatch()).error?.code,"P0409");
    await call(201,"PATCH",409,{ id, expectedVersion: 7, action: "execute", digest, run:randomUUID() });
    await call(206,"PATCH",200,{ id, expectedVersion: 7, action: "revoke" });
    assert.equal((await dispatch()).error?.code,"P0409");
    await call(201,"PATCH",409,{ id, expectedVersion: 8, action: "execute", digest, run: randomUUID() });
  },
};
