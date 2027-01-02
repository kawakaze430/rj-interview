import { randomUUID } from "node:crypto";
import { z } from "zod";
import { TenantCircuitBreaker, DomainError, computeSha256Hex } from "../../core/shared/production_kernel";
import type { AuthenticatedPrincipal } from "@/lib/server-auth-guard";
import type { CreateRebacCheckInput, RebacCheckPayload, UpdateRebacCheckInput } from "./r22_authzed_rebac_tenant_isolation_schema";

const circuit=TenantCircuitBreaker.shared("r22.permissions");
export const proofSchema=z.object({
  checkedAt:z.object({token:z.string().min(1).max(2048)}),
  permissionship:z.enum(["PERMISSIONSHIP_HAS_PERMISSION","PERMISSIONSHIP_NO_PERMISSION","PERMISSIONSHIP_CONDITIONAL_PERMISSION"]),
});
type Actor=Pick<AuthenticatedPrincipal,"tenantId"|"actorId"|"permissions">;

export function permissionRequest(actor:Actor,input:CreateRebacCheckInput) {
  const {tuple,permission}=input;
  if(tuple.subjectType!=="user" || (tuple.subjectId!=="self" && tuple.subjectId!==actor.actorId) ||
    !/^[a-zA-Z0-9_-]+$/.test(tuple.resourceId) ||
    (tuple.resourceType==="workspace" && tuple.resourceId!==actor.tenantId)) {
    throw new DomainError("FORBIDDEN","Only your own scoped resources can be checked.",403);
  }
  return {
    resource:{objectType:tuple.resourceType,objectId:actor.tenantId+":"+tuple.resourceId},
    subject:{object:{objectType:"user",objectId:actor.tenantId+":"+actor.actorId}},
    permission, consistency:{fullyConsistent:true},
  };
}

export async function authorize(actor:Actor,input:CreateRebacCheckInput):Promise<RebacCheckPayload> {
  const request=permissionRequest(actor,input);
  const tuple={...input.tuple,subjectId:actor.actorId};
  let proof:z.infer<typeof proofSchema>|undefined;
  const base=process.env.R22_AUTHZED_URL;
  const token=process.env.R22_AUTHZED_TOKEN;
  if (base && token && !input.simulateDegraded && !input.simulateOutboxFailure) {
    try {
      proof=await circuit.run(actor.tenantId,async()=>{
        const url=new URL("/v1/permissions/check",base);
        if(url.protocol!=="https:" || url.username || url.password) throw new Error("Invalid R22 endpoint");
        const response=await fetch(url,{method:"POST",redirect:"error",cache:"no-store",
          headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},
          body:JSON.stringify(request),signal:AbortSignal.timeout(1500)});
        if(!response.ok) throw new Error("Permission check unavailable");
        return proofSchema.parse(await response.json());
      });
    } catch { proof=undefined; }
  }
  const local=input.permission==="read"?"core:read":input.permission==="write"?"core:write":"core:admin";
  const allowed=actor.permissions.includes(local) && proof?.permissionship==="PERMISSIONSHIP_HAS_PERMISSION";
  const zedToken=proof?.checkedAt.token??"";
  return { tuple,permission:input.permission,allowed,zedToken,consistencyMode:"fully_consistent",
    decisionReason:allowed?"Verified by R22.":proof?"Permission denied.":"No current R22 proof.",
    degradedMode:!proof,...(!proof?{fallbackReason:"R22_UNAVAILABLE"}:{}),
    outbox:[{outboxId:randomUUID(),eventType:"com.vitatalent.r04.r22_authzed_rebac_tenant_isolation.v1",
      status:proof?"DELIVERED":"PENDING",attempts:1,updatedAt:new Date().toISOString(),
      checksum:computeSha256Hex({request,allowed,zedToken})}],
  };
}

export async function refresh(actor:Actor,previous:RebacCheckPayload,change?:UpdateRebacCheckInput) {
  const next=await authorize(actor,{tuple:previous.tuple,permission:previous.permission,
    consistencyMode:"fully_consistent",simulateDegraded:change?.simulateDegraded??false,simulateOutboxFailure:false});
  const pending=previous.outbox.at(-1);
  if(change?.replayOutbox && pending?.status==="PENDING"){
    const entry=next.outbox[0];
    entry.attempts=pending.attempts+1;
    entry.outboxId=pending.outboxId;
    if (!next.degradedMode) entry.status="REPLAYED";
  }
  return {...next,incidentResolutionNote:change?.incidentResolutionNote??previous.incidentResolutionNote};
}
