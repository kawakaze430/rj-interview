import { requireAdmin } from "../../core/review/access";
import type { Workflow } from "../../core/review/workflow";
import { computeSha256Hex } from "../../core/shared/production_kernel";
import { create, patch, roles, type Setup, type Change, type Pack } from "./assessment_pack_governance_legal_sign_off_schema";
import { draft, transition } from "./assessment_pack_governance_legal_sign_off_adapter";

export const workflow: Workflow<Setup, Change, Pack> = {
  table: "rj_interview_pack_governance_f54", create, patch, start: draft, change: transition,
  describe: v => ({ key: computeSha256Hex(v.packKey), readers: [v.author, ...roles.map(r => v[r])],
    label: v.packKey, status: v.published ? "COMPLETED" : "PENDING" }),
  project: (v,a) => { requireAdmin(a); return v; },
};
