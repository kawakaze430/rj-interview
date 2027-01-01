import { requireAdmin, requireAccess, check } from "../../core/review/access";
import type { Workflow } from "../../core/review/workflow";
import { computeSha256Hex, DomainError } from "../../core/shared/production_kernel";
import { create, patch, roles, type Setup, type Change, type Pack } from "./assessment_pack_governance_legal_sign_off_schema";
import { draft, transition, differences } from "./assessment_pack_governance_legal_sign_off_adapter";

export const workflow: Workflow<Setup, Change, Pack> = {
  table: "rj_interview_pack_governance_f54", create, patch, start: draft, async change(pack,edit,a) {
    if (edit.action !== "bind") return transition(pack,edit,a);
    requireAccess(a.role === "OWNER" && pack.author === a.actorId);
    const { supabaseAdmin } = await import("@/lib/supabase/admin");
    const { data,error } = await supabaseAdmin.rpc("rj_pack_snapshot", {
      p_workspace: a.tenantId, p_interview: edit.interviewId,
    });
    if (error) throw new DomainError("PACK_UNAVAILABLE","Cannot capture this interview.",503);
    check(typeof data === "string", "No interview in this workspace.");
    return transition(pack,edit,a,data);
  },
  describe: v => ({ key: computeSha256Hex(v.packKey), readers: [v.author, ...roles.map(r => v[r])],
    label: v.packKey, status: v.published ? "COMPLETED" : "PENDING" }),
  project: (v,a) => { requireAdmin(a); return { ...v, differences: differences(v) }; },
};
