import { createHmac } from "node:crypto";
import { supabaseAdmin } from "../src/lib/supabase/admin";
import { allowedCallback, computeJitteredBackoffMs } from "../core/recruiter/recruiter_async_screen_portals_adapter";
import type { AsyncPortalPayload } from "../core/recruiter/recruiter_async_screen_portals_schema";
import { TenantCircuitBreaker, computeSha256Hex } from "../core/shared/production_kernel";

type Claim = {
  id: string; lease: string; tenant: string; portal: string; revision: number;
  active: boolean; payload: AsyncPortalPayload; attempt: number; checksum: string;
};

async function deliver(job: Claim, secret: string) {
  const {payload,tenant,attempt}=job;
  const url=payload.targetWebhookUrl;
  let status=0;
  let retry=false;
  if (url && job.active && allowedCallback(tenant,url) && attempt<=1+payload.maxRetries &&
    Date.parse(payload.expiresAt)>Date.now()) {
    const body=JSON.stringify({
      specversion:"1.0",id:job.id,subject:job.portal,source:"/api/v2/rj_interview/recruiter-async-screen-portals",
      type:"com.vitatalent.r04.recruiter_async_screen_portals.v1",
      data:{tenant,revision:job.revision,jobReqId:payload.jobReqId,status:payload.portalStatus,checksum:job.checksum},
    });
    const circuit=TenantCircuitBreaker.shared("portal."+computeSha256Hex(url).slice(0,24));
    try {
      await circuit.run(tenant,async()=>{
        const response=await fetch(url,{method:"POST",body,redirect:"error",signal:AbortSignal.timeout(5000),
          headers:{"Content-Type":"application/cloudevents+json","Idempotency-Key":job.id,
            "X-Portal-Signature":"sha256="+createHmac("sha256",secret).update(body).digest("hex")}});
        status=response.status;
        await response.body?.cancel();
        if(status===429 || status===408 || status>=500) throw new Error("Temporary delivery failure");
      });
    } catch { retry=attempt<=payload.maxRetries; }
  }
  const due=Date.now()+computeJitteredBackoffMs(attempt,500,job.id);
  const phase=status>=200 && status<300 ? "sent" : retry && due<Date.parse(payload.expiresAt) ? "queued" : "dead";
  const {error}=await supabaseAdmin.from("r04_portal_delivery")
    .update({phase,due:new Date(due).toISOString(),lease:null,expires:null,result:status||null})
    .eq("id",job.id).eq("lease",job.lease);
  if(error) throw new Error("Could not settle portal lease");
}

async function drain() {
  const key=process.env.R04_PORTAL_DELIVERY_SECRET;
  if (!key || key.length<32 || !process.env.R04_PORTAL_CALLBACKS) throw new Error("Configure portal delivery first");
  const {data,error}=await supabaseAdmin.rpc("r04_claim_portals");
  if(error || !Array.isArray(data)) throw new Error("Cannot lease callbacks");
  await Promise.all(data.map(job=>deliver(job,key)));
}
drain().catch(()=>{console.error("Portal dispatch batch failed");process.exitCode=1;});
