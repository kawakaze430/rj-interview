import { z } from "zod";
import { authenticateServerRequest,noStoreJson } from "@/lib/server-auth-guard";
import { requireAdmin,uid } from "../../../../../../../core/review/access";
import { DomainError } from "../../../../../../../core/shared/production_kernel";
import { boundedBody } from "../../../../../../../core/review/workflow";
import { drain } from "../../../../../../../enterprise/internal-mobility/directory";

export async function POST(request:Request){
  try{
    const {workspace}=z.strictObject({workspace:uid}).parse(await boundedBody(request));
    const auth=await authenticateServerRequest(request,{requiredPermission:"core:write",explicitWorkspace:true,workspaceId:workspace});
    if(!auth.ok) return auth.response;
    requireAdmin(auth.principal);
    return noStoreJson({delivered:await drain(auth.principal.tenantId)});
  } catch(e) {
    const status=e instanceof z.ZodError?400:e instanceof DomainError?e.status:503;
    return noStoreJson({error:"Cannot deliver pending roles."},{status});
  }
}
