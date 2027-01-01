import { z } from "zod";
import { authenticateServerRequest, noStoreJson } from "@/lib/server-auth-guard";
import { persisted, readRows, requireAdmin, requireAccess, uid } from "../../../../../../../core/review/access";
import { boundedBody } from "../../../../../../../core/review/workflow";
import { DomainError } from "../../../../../../../core/shared/production_kernel";
import { agreement } from "../../../../../../../scoring/career-ladder-mapper/enterprise_career_ladder_leveling_mapper_l3_l8_adapter";
import type { Mapping } from "../../../../../../../scoring/career-ladder-mapper/enterprise_career_ladder_leveling_mapper_l3_l8_schema";

const query = z.strictObject({ workspace:uid.optional(),ids:z.array(uid).min(1).max(100) })
  .refine(v=>new Set(v.ids).size===v.ids.length);
const table="rj_interview_career_ladder_maps_f58";
export async function POST(request: Request) {
  try {
    const input=query.parse(await boundedBody(request));
    const auth=await authenticateServerRequest(request,{requiredPermission:"core:read",
      explicitWorkspace:true, workspaceId:input.workspace});
    if(!auth.ok) return auth.response;
    const a=auth.principal;
    requireAdmin(a);
    const values=await persisted(table,a,async()=>{
      const cohort:Mapping[]=[];
      for(let i=0;i<input.ids.length;i+=5) {
        const batch=await Promise.all(input.ids.slice(i,i+5).map(id=>readRows<Mapping>(table,a,{id,limit:1})));
        for(const [row] of batch) {
          requireAccess(a.actorId===row.actor_id);
          cohort.push(row.payload_json.value);
        }
      }
      return cohort;
    });
    return noStoreJson({data:agreement(values)});
  } catch(e) {
    const status=e instanceof z.ZodError ? 400 : e instanceof DomainError ? e.status : 503;
    return noStoreJson({error:"Invalid or unavailable review cohort."},{status});
  }
}
