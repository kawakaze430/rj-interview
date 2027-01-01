import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { actor } from "./review-actors";
import { attest, project, change, verifyBadge } from "../enterprise/internal-mobility/internal_mobility_workforce_skills_verification_adapter";
import { patch } from "../enterprise/internal-mobility/internal_mobility_workforce_skills_verification_schema";

test("F76 separate issuer, employee and manager with revocable sharing and no key fallback", () => {
  const employee = actor(204), manager = actor(206,"ADMIN");
  let v = attest({ employeeId: employee.actorId, manager: manager.actorId, assessment: randomUUID(),
    skillAssessments: [{ skillName: "SQL", verifiedScore: 83, targetThreshold: 70 }], openInternalRoles: [] },actor(201,"OWNER"));
  const base = { id: randomUUID(), expectedVersion: 1 };
  const accept = { ...base, action: "accept" as const };
  assert.equal(patch.safeParse({ ...accept, viewerRole: "EMPLOYEE" }).success, false);
  assert.throws(() => change(v,accept,manager));
  const env = { ...process.env };
  try {
    delete process.env.RJ_INTERVIEW_SIGNING_SECRET;
    assert.throws(() => change(v,accept,employee));
    process.env.RJ_INTERVIEW_SIGNING_SECRET = randomUUID();
    v = change(v,accept,employee);
    assert.throws(() => project(v,manager));
    v = change(v,{ ...base, action: "share" },employee);
    assert.deepEqual(Object.keys(project(v,manager)), ["badge"]);
    const sig = v.badge!.signature;
    assert.deepEqual(verifyBadge(v,manager,sig).skills,["SQL"]);
    assert.throws(() => verifyBadge(v,actor(201,"OWNER"),sig));
    assert.throws(() => project(v,actor(206)));
    assert.throws(() => project({ ...v, badge: { ...v.badge!, signature: "00" } }, manager));
    v = change(v,{ ...base, action: "revoke" },employee);
    assert.throws(() => project(v,manager));
    assert.equal(v.badge,null);
    assert.throws(() => verifyBadge(v,employee,sig));
  } finally { process.env = env; }
});

test("F76 employee decisions require a session and signed R19 receipts distinguish removal",async()=>{
  const {requireSession,sendBadge}=await import("../enterprise/internal-mobility/directory");
  const {createHmac}=await import("node:crypto");
  const a=actor(204);
  assert.throws(()=>requireSession({...a,authMethod:"api_key"}));
  const key=randomUUID(),item={workspace:a.tenantId,assessment:randomUUID(),sequence:2};
  const seen:string[]=[];
  const send:typeof fetch=async(_,options)=>{
    const h=new Headers(options?.headers),raw=String(options?.body),msg=JSON.parse(raw);
    assert.equal(h.get("X-R04-Signature"),createHmac("sha256",key).update(h.get("X-R04-Timestamp")+"."+raw).digest("hex"));
    if(msg.action==="DELETE") assert.ok(!raw.includes(item.assessment)&&!raw.includes(a.actorId));
    seen.push(msg.action);
    return Response.json({id:h.get("Idempotency-Key")});
  };
  const url="https://example.test/graph";
  await sendBadge(item,{badge:{employee:a.actorId}},url,key,send);
  await sendBadge({...item,sequence:3},null,url,key,send);
  assert.deepEqual(seen,["UPSERT","DELETE"]);
  await assert.rejects(sendBadge(item,null,url,key,async()=>Response.json({id:"wrong"})));
});

test("F76 SSO mode binds a human session to the configured organization provider",async()=>{
  const {requireSession}=await import("../enterprise/internal-mobility/directory");
  const employee={...actor(204),identityProvider:"sso:workspace"};
  requireSession(employee,"sso:workspace");
  assert.throws(()=>requireSession(employee,"sso:other"));
  assert.throws(()=>requireSession({...employee,identityProvider:"email"},"email"));
  assert.throws(()=>requireSession({...employee,authMethod:"api_key"},"sso:workspace"));
  assert.throws(()=>requireSession(actor(204),"sso:workspace"));
});
