import { z } from "zod";
import { authenticateServerRequest, noStoreJson } from "@/lib/server-auth-guard";
import { persisted, readRows, requireAdmin,uid } from "../../../../../../../core/review/access";
import { boundedBody } from "../../../../../../../core/review/workflow";
import { DomainError } from "../../../../../../../core/shared/production_kernel";
import { compareCohorts } from "../../../../../../../scoring/longitudinal-calibration/longitudinal_talent_graph_outcome_calibration_adapter";
import type { Cohort } from "../../../../../../../scoring/longitudinal-calibration/longitudinal_talent_graph_outcome_calibration_schema";
import { flush,table } from "../../../../../../../scoring/longitudinal-calibration/delivery";

const body=z.discriminatedUnion("action",[
  z.strictObject({action:z.literal("compare"),workspace:uid.optional(),ids:z.array(uid).min(2).max(12)}),
  z.strictObject({action:z.literal("deliver"),workspace:uid.optional(),id:uid}),
]);
export async function POST(request:Request){
  try {
    const op=body.parse(await boundedBody(request));
    const auth=await authenticateServerRequest(request,{requiredPermission:op.action==="deliver"?"core:write":"core:read",
      explicitWorkspace:true,workspaceId:op.workspace});
    if(!auth.ok) return auth.response;
    const a=auth.principal;
    requireAdmin(a);
    if(op.action==="deliver") {
      const data=await flush(a,op.id);
      return noStoreJson({data},{status:data.R07&&data.R37?200:503});
    }
    const rows=await persisted(table,a,()=>Promise.all(op.ids.map(async id=>
      (await readRows<Cohort>(table,a,{id,limit:1}))[0].payload_json.value)));
    return noStoreJson({data:compareCohorts(rows,a)});
  } catch(e) {
    const status=e instanceof z.ZodError?400:e instanceof DomainError?e.status:503;
    return noStoreJson({error:"Cohorts unavailable or incompatible."},{status});
  }
}
