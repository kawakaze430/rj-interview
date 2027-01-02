import { z } from "zod";
import { authenticateServerRequest, noStoreJson } from "@/lib/server-auth-guard";
import { label, persisted, readRows, uid } from "../../../../../../../core/review/access";
import { DomainError } from "../../../../../../../core/shared/production_kernel";
import { mediaKey } from "../../../../../../../scoring/shadow-calibration/panel-delivery";
import type { Calibration } from "../../../../../../../scoring/shadow-calibration/interviewer_training_shadow_calibration_mode_schema";

const table = "rj_interview_shadow_calibration_f65";
const query = z.strictObject({ id:uid, mock:label,workspace:uid.optional() });
export async function GET(request: Request) {
  try {
    const input = query.parse(Object.fromEntries(new URL(request.url).searchParams));
    const auth = await authenticateServerRequest(request,{requiredPermission:"core:read",workspaceId:input.workspace,explicitWorkspace:true});
    if (!auth.ok) return auth.response;
    const a = auth.principal;
    const [row] = await persisted(table,a,() => readRows<Calibration>(table,a,{id:input.id,limit:1}));
    const path = mediaKey(row.payload_json.value,a,input.mock);
    const { supabaseAdmin } = await import("@/lib/supabase/admin");
    const url = await persisted(table,a,async () => {
      const { data,error } = await supabaseAdmin.storage.from("calibration-vault").createSignedUrl(path,60);
      if (!data || error) throw new Error("Vault unavailable.");
      return data.signedUrl;
    });
    return new Response(null,{status:307,headers:{ Location:url,"Cache-Control":"no-store","Referrer-Policy":"no-referrer" }});
  } catch(e) {
    return noStoreJson({error:"Recording unavailable."},{ status:e instanceof DomainError ? e.status : e instanceof z.ZodError ? 400 : 503 });
  }
}
