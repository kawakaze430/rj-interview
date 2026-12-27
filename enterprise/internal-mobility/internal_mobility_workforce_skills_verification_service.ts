import type { Workflow } from "../../core/review/workflow";
import { create, patch, type Setup, type Edit, type Mobility } from "./internal_mobility_workforce_skills_verification_schema";
import { attest, change, project } from "./internal_mobility_workforce_skills_verification_adapter";

export const workflow: Workflow<Setup,Edit,Mobility> = {
  table: "rj_interview_internal_mobility_skills_f76", create, patch, start: attest, change, project,
  describe: v => ({ key: v.assessment, label: v.assessment,
    readers: [v.employeeId, v.issuer, ...(v.shared && !v.revoked ? [v.manager] : [])],
    status: v.revoked || v.badge ? "COMPLETED" : "PENDING" }),
};
