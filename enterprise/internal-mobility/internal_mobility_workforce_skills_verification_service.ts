import { computeSha256Hex } from "../../core/shared/production_kernel";
import { after } from "next/server";
import { z } from "zod";
import { uid } from "../../core/review/access";
import { bind, mayRead, requireSession, directory, drain } from "./directory";
import type { Workflow } from "../../core/review/workflow";
import { create, patch, type Setup, type Edit, type Mobility } from "./internal_mobility_workforce_skills_verification_schema";
import { attest, change, project } from "./internal_mobility_workforce_skills_verification_adapter";

export const workflow: Workflow<Setup | {assessment:string},Edit,Mobility> = {
  table: "rj_interview_internal_mobility_skills_f76", create:z.union([create,z.strictObject({assessment:uid})]), patch,
  async start(input,a) { return attest(await bind(input,a),a); },
  change(v,edit,a){
    requireSession(a);
    const result=change(v,edit,a);
    if(edit.action!=="accept") after(async()=>{
      try { await drain(a.tenantId); } catch { console.warn("R19 delivery pending"); }
    });
    return result;
  },
  async project(v,a) {
    await mayRead(v,a);
    if(a.actorId===v.employeeId && !v.revoked) {
      // A directory outage must not prevent the employee from hiding a badge.
      try {
        const current=await directory(a,v.assessment);
        if(current.employeeId===v.employeeId && current.manager===v.manager &&
          computeSha256Hex(current.skillAssessments)===computeSha256Hex(v.skillAssessments))
          return project({...v,openInternalRoles:current.openInternalRoles},a);
      } catch { /* Withhold matches on unavailable directory data. */ }
      return {assessment:v.assessment,refreshRequired:true,matches:[],managerOptInSharing:false};
    }
    return project(v,a);
  },
  describe: v => ({ key: v.assessment, label: v.assessment,
    readers: [v.employeeId, v.issuer, ...(v.shared && !v.revoked ? [v.manager] : [])],
    status: v.revoked || v.badge ? "COMPLETED" : "PENDING" }),
};
