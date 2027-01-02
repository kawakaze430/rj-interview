import { createHmac } from "node:crypto";
import { z } from "zod";
import { type Actor, check, requireAccess, requireAdmin, uid } from "../../core/review/access";
import { computeSha256Hex, DomainError, TenantCircuitBreaker } from "../../core/shared/production_kernel";
import { create,type Mobility,type Setup } from "./internal_mobility_workforce_skills_verification_schema";

export function requireSession(a:Actor,provider=process.env.RJ_MOBILITY_SSO_PROVIDER) {
  requireAccess(a.authMethod==="session");
  if(provider!==undefined) requireAccess(!!provider.trim() && !["email","phone","anonymous"].includes(provider.trim()) &&
    a.identityProvider===provider.trim());
}

export async function directory(a:Actor,assessment:string) {
  const {supabaseAdmin:db}=await import("@/lib/supabase/admin");
  const {data,error}=await db.from("rj_mobility_sources").select("employee,manager,scores,vacancies,expires_at,sso_verified")
    .eq("workspace",a.tenantId).eq("assessment",assessment).maybeSingle();
  if(error) throw new DomainError("DIRECTORY","Directory unavailable.",503);
  check(data?.sso_verified && Date.parse(data.expires_at)>Date.now(),"Refresh the verified assessment.");
  return create.parse({assessment,employeeId:data.employee,manager:data.manager,
    skillAssessments:data.scores,openInternalRoles:data.vacancies});
}

export async function bind(request: Setup | {assessment:string},a:Actor) {
  requireAdmin(a);
  requireSession(a);
  const current=await directory(a,request.assessment);
  if("employeeId" in request) check(computeSha256Hex(request)===computeSha256Hex(current),"Use current directory evidence.");
  return current;
}

export async function activeBadge(workspace:string,assessment:string) {
  const {supabaseAdmin}=await import("@/lib/supabase/admin");
  const {data,error}=await supabaseAdmin.rpc("rj_shared_skill",{p_org:workspace,p_ref:assessment});
  if(error) throw new DomainError("DIRECTORY","Cannot check consent.",503);
  return data;
}
export async function mayRead(v:Mobility,a:Actor) {
  requireSession(a);
  if(a.actorId===v.manager) requireAccess(!!await activeBadge(a.tenantId,v.assessment));
}

const event=z.object({sequence:z.number().int().positive(),workspace:uid,assessment:uid});
export async function sendBadge(item:z.infer<typeof event>,grant:unknown,endpoint:string,key:string,send:typeof fetch=fetch) {
  const url=new URL(endpoint);
  if(url.protocol!=="https:" || url.username || url.password || key.trim().length<32) throw new Error("R19 configuration");
  const id=item.workspace+":"+item.sequence;
  const reference=computeSha256Hex([item.workspace,item.assessment]);
  const body=JSON.stringify({id,reference,sequence:item.sequence,action:grant?"UPSERT":"DELETE",grant:grant??null});
  const timestamp=String(Date.now());
  const response=await send(url,{ method:"POST",redirect:"error",signal:AbortSignal.timeout(4000),body,
    headers:{"Content-Type":"application/json","Idempotency-Key":id,"X-R04-Timestamp":timestamp,
      "X-R04-Signature":createHmac("sha256",key).update(timestamp+"."+body).digest("hex")} });
  if(!response.ok || (await response.json()).id!==id) throw new Error("R19 acknowledgement missing");
}
export async function drain(tenant:string) {
  const endpoint=process.env.RJ_R19_GRAPH_URL, key=process.env.RJ_R19_GRAPH_SECRET;
  if(!endpoint||!key) throw new DomainError("GRAPH_CONFIG","Graph delivery unavailable.",503);
  const {supabaseAdmin:db}=await import("@/lib/supabase/admin");
  return TenantCircuitBreaker.shared("review.r19").run(tenant,async()=>{
    const {data,error}=await db.from("rj_skill_events").select("*").eq("workspace",tenant)
      .is("delivered_at",null).order("sequence").limit(10);
    if(error||!data) throw new Error("Queue unavailable");
    for(const item of event.array().parse(data)){
      await sendBadge(item,await activeBadge(tenant,item.assessment),endpoint,key);
      const ack=await db.from("rj_skill_events").update({delivered_at:new Date().toISOString()})
        .eq("workspace",tenant).eq("sequence",item.sequence);
      if(ack.error) throw new Error("Receipt unavailable");
    }
    return data.length;
  });
}
