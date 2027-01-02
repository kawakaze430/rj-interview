import { z } from "zod";
import { authenticateServerRequest, noStoreJson } from "@/lib/server-auth-guard";
import { persisted, readRows, uid } from "../../../../../../../core/review/access";
import { DomainError } from "../../../../../../../core/shared/production_kernel";
import type { Room } from "../../../../../../../scoring/calibration-consensus/hiring_committee_calibration_consensus_room_schema";

const query = z.strictObject({ workspace: uid.optional(), room: uid, round: uid, person: uid,
  index: z.coerce.number().int().min(0).max(19) });
const table = "rj_interview_calibration_consensus_f44";
export async function GET(request: Request) {
  try {
    const q = query.parse(Object.fromEntries(new URL(request.url).searchParams));
    const auth = await authenticateServerRequest(request,{ requiredPermission:"core:read",
      explicitWorkspace:true, workspaceId:q.workspace });
    if (!auth.ok) return auth.response;
    const a = auth.principal;
    const [row] = await persisted(table,a,() => readRows<Room>(table,a,{id:q.room,limit:1}));
    const round = row.payload_json.value.rounds.find(r => r.id === q.round);
    const ref = round?.submissions[q.person]?.evidenceQuotes[q.index];
    const id = ref?.startsWith("video:") && uid.safeParse(ref.slice(6));
    if (!id || !id.success) return noStoreJson({ error:"Clip unavailable" },{ status:404 });
    const { supabaseAdmin } = await import("@/lib/supabase/admin");
    const signed = await persisted(table,a,async () => {
      const path = [a.tenantId,q.round,q.person,id.data + ".mp4"].join("/");
      const { data,error } = await supabaseAdmin.storage.from("committee-clips").createSignedUrl(path,30);
      if (error || !data) throw new Error("Unavailable");
      return data.signedUrl;
    });
    return new Response(null,{ status:307,headers:{ Location:signed,"Cache-Control":"no-store","Referrer-Policy":"no-referrer" } });
  } catch (e) {
    return noStoreJson({ error:"Clip unavailable" },{status:e instanceof z.ZodError ? 400 : e instanceof DomainError ? e.status : 503});
  }
}
