import { routes } from "../../../../../../core/review/workflow";
import { workflow } from "../../../../../../scoring/calibration-consensus/hiring_committee_calibration_consensus_room_service";

export const runtime = "nodejs";
const handlers = routes(workflow);
export const GET = handlers.GET;
export const POST = handlers.POST;
export const PATCH = handlers.PATCH;

import { authenticateServerRequest, noStoreJson } from "@/lib/server-auth-guard";
import { boundedBody } from "../../../../../../core/review/workflow";
import { persisted, requireAdmin, uid } from "../../../../../../core/review/access";
import { DomainError } from "../../../../../../core/shared/production_kernel";
import { z } from "zod";

export async function PUT(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const workspaceId = uid.optional().parse(params.get("workspace") ?? undefined);
    const auth = await authenticateServerRequest(request, { explicitWorkspace: true, workspaceId, requiredPermission: "core:write" });
    if (!auth.ok) return auth.response;
    const a = auth.principal;
    requireAdmin(a);
    const plan = workflow.create.parse(await boundedBody(request));
    const { supabaseAdmin } = await import("@/lib/supabase/admin");
    const sealed = await persisted(workflow.table, a, async () => {
      const { data, error } = await supabaseAdmin.rpc("rj_seal_committee", {
        p_workspace: a.tenantId, p_user: a.actorId, p_session: plan.candidateSessionId,
        p_rounds: plan.roundIds, p_cutoff: plan.meetingStart,
      });
      if (error) throw new DomainError("SCHEDULE", "Unable to seal schedule.", error.code === "42501" ? 403 : 503);
      return data === true;
    });
    return sealed ? noStoreJson({ data: { sealed } }) :
      noStoreJson({ error: { message: "Seal the full panel before scoring with a future meeting time." } }, { status: 409 });
  } catch (e) {
    return noStoreJson({ error: { message: "Cannot save meeting plan." } },
      { status: e instanceof z.ZodError ? 400 : e instanceof DomainError ? e.status : 503 });
  }
}
