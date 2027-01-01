import { createHmac } from "node:crypto";
import { type Actor, readRows, requireAdmin } from "../../core/review/access";
import { computeSha256Hex, TenantCircuitBreaker } from "../../core/shared/production_kernel";
import type { Cohort } from "./longitudinal_talent_graph_outcome_calibration_schema";
import { metrics } from "./longitudinal_talent_graph_outcome_calibration_adapter";

export const table="rj_interview_longitudinal_talent_graph_f78";
export function publication(v:Cohort,a:Actor,revision:number,destination:"R07"|"R37"){
  const key=computeSha256Hex([a.tenantId,v.cohort]);
  const data=metrics(v,a);
  const id=key+":"+destination+":"+revision;
  if(data.suppressed || !v.fingerprints || Object.keys(v.members).some(k=>!v.fingerprints?.[k]))
    return {id,key,revision,action:"RETRACT"};
  const alert=data.driftAlert || data.dimensions?.some(d=>d.driftAlert) || data.questions?.some(q=>q.review);
  if(destination==="R07") return {id,key,revision,action:alert?"ALERT":"CLEAR",
    department:data.department,geography:data.geography,drift:data.driftAlert,
    dimensions:data.dimensions?.filter(d=>d.driftAlert).map(d=>d.code),
    questions:data.questions?.filter(q=>q.review).map(q=>q.code)};
  return {id,key,revision,action:"REPLACE",data};
}
export async function deliver(payload:ReturnType<typeof publication>,url:string,secret:string,send:typeof fetch=fetch){
  const endpoint=new URL(url);
  if(endpoint.protocol!=="https:" || endpoint.username || endpoint.password || secret.trim().length<32)
    throw new Error("Invalid destination");
  const body=JSON.stringify(payload),timestamp=String(Date.now());
  const response=await send(endpoint,{method:"POST",body,redirect:"error",signal:AbortSignal.timeout(3500),
    headers:{"Content-Type":"application/json","Idempotency-Key":payload.id,"X-R04-Timestamp":timestamp,
      "X-R04-Signature":createHmac("sha256",secret).update(timestamp+"."+body).digest("hex")}});
  if(!response.ok || (await response.json()).id!==payload.id) throw new Error("Missing receipt");
}

export async function flush(a:Actor,id:string) {
  requireAdmin(a);
  const {supabaseAdmin:db}=await import("@/lib/supabase/admin");
  const [row]=await readRows<Cohort>(table,a,{id,limit:1});
  const outcomes=await Promise.allSettled((["R07","R37"] as const).map(async destination=>{
    const url=process.env["RJ_"+destination+"_DRIFT_URL"],secret=process.env["RJ_"+destination+"_DRIFT_KEY"];
    if(!url||!secret) throw new Error("Delivery unconfigured");
    const pending=await db.from("rj_drift_outbox").select("revision").eq("workspace",a.tenantId)
      .eq("record_id",id).eq("destination",destination).eq("revision",row.version).is("sent_at",null).maybeSingle();
    if(pending.error) throw new Error("Queue unavailable");
    if(!pending.data) return;
    const payload=publication(row.payload_json.value,a,row.version,destination);
    await TenantCircuitBreaker.shared("review.drift."+destination).run(a.tenantId,()=>deliver(payload,url,secret));
    const receipt=await db.from("rj_drift_outbox").update({sent_at:new Date().toISOString()}).eq("workspace",a.tenantId)
      .eq("record_id",id).eq("destination",destination).lte("revision",row.version).is("sent_at",null);
    if(receipt.error) throw new Error("Receipt unavailable");
  }));
  return {R07:outcomes[0].status==="fulfilled",R37:outcomes[1].status==="fulfilled"};
}
