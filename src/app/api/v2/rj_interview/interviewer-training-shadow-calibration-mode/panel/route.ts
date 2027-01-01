import { z } from "zod";
import { authenticateServerRequest, noStoreJson } from "@/lib/server-auth-guard";
import { label, requireAdmin, uid } from "../../../../../../../core/review/access";
import { DomainError } from "../../../../../../../core/shared/production_kernel";
import { eligible, retryDelivery } from "../../../../../../../scoring/shadow-calibration/panel-delivery";

async function panel(request: Request) {
  try {
    const params = Object.fromEntries(new URL(request.url).searchParams);
    const workspaceId = uid.optional().parse(params.workspace);
    const admin = await authenticateServerRequest(request,{ requiredPermission:request.method==="GET" ? "core:read" : "core:write",
      explicitWorkspace:true,workspaceId });
    if (!admin.ok) return admin.response;
    const a = admin.principal;
    requireAdmin(a);
    if (request.method==="POST") return noStoreJson({ delivered: await retryDelivery(a) });
    const input = z.strictObject({ workspace:uid.optional(), trainee:uid, track:label }).parse(params);
    return noStoreJson({ eligible:await eligible(a.tenantId,input.trainee,input.track) });
  } catch(e) {
    return noStoreJson({ eligible:false },{status:e instanceof DomainError ? e.status : e instanceof z.ZodError ? 400 : 503});
  }
}
export const GET=panel;
export const POST=panel;
