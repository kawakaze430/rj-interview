import { createHmac } from "node:crypto";
import { z } from "zod";
import { DomainError, TenantCircuitBreaker } from "../../core/shared/production_kernel";
import { type Actor, check, requireAccess, requireAdmin, uid } from "../../core/review/access";
import type { Calibration } from "./interviewer_training_shadow_calibration_mode_schema";

const key = z.string().regex(/^[A-Za-z0-9_-]{1,120}$/);
export function mediaKey(v: Calibration, actor: Actor, mockId: string) {
  requireAccess(actor.actorId === v.trainee);
  const item = v.mocks[v.attempts.length];
  check(item && item.id === mockId, "Only the assigned mock is available.");
  return uid.parse(actor.tenantId) + "/" + key.parse(item.recording) + ".mp4";
}
const record = z.object({ sequence:z.number().int().positive(), workspace:uid, trainee:uid,
  track:z.string().min(1).max(120), revision:z.number().int().positive(),valid_until:z.string().nullable() });
type Event = z.infer<typeof record>;
export async function eligible(workspace: string, trainee: string, track: string) {
  const { supabaseAdmin } = await import("@/lib/supabase/admin");
  const { data,error } = await supabaseAdmin.rpc("rj_panel_eligible", {p_tenant:workspace,p_user:trainee,p_track:track});
  if (error || typeof data !== "boolean") throw new DomainError("PANEL_UNAVAILABLE","Panel authority unavailable.",503);
  return data;
}

export async function deliver(event: Event, current: boolean, endpoint: string, secret: string,
  send: typeof fetch = fetch, now = Date.now()) {
  const url = new URL(endpoint);
  if (url.protocol !== "https:" || url.username || url.password || secret.trim().length < 32) {
    throw new Error("Invalid R18 delivery configuration.");
  }
  const id = event.workspace + ":" + event.sequence;
  const active = current && !!event.valid_until && Date.parse(event.valid_until)>now;
  const body = JSON.stringify({ id, type:"r04.panel.eligibility.v1", sequence:event.sequence, workspace:event.workspace,
    trainee:event.trainee, track:event.track, revision:event.revision, eligible:active,
    expires:active ? event.valid_until : null });
  const mac = createHmac("sha256",secret).update(now+"."+body).digest("hex");
  const response = await send(url,{method:"POST",body,redirect:"error",signal:AbortSignal.timeout(5000),
    headers:{"Content-Type":"application/json","Idempotency-Key":id,"X-R04-Timestamp":String(now),"X-R04-Signature":mac}});
  if (!response.ok || (await response.json())?.id !== id) throw new Error("Missing R18 receipt.");
}

export async function flush(a: Actor) {
  const endpoint = process.env.RJ_R18_PANEL_ENDPOINT, secret = process.env.RJ_R18_PANEL_SECRET;
  if (!endpoint || !secret) throw new DomainError("PANEL_CONFIG","R18 delivery is unconfigured.",503);
  const { supabaseAdmin: db } = await import("@/lib/supabase/admin");
  return TenantCircuitBreaker.shared("review.r18").run(a.tenantId,async () => {
    const { data,error } = await db.from("rj_panel_changes").select("*").eq("workspace",a.tenantId)
      .is("delivered_at",null).order("sequence").limit(10);
    if (error || !data) throw new Error("Cannot read panel queue.");
    for (const row of data) {
      const e = record.parse(row);
      await deliver(e,await eligible(e.workspace,e.trainee,e.track),endpoint,secret);
      const result = await db.from("rj_panel_changes").update({delivered_at:new Date().toISOString()})
        .eq("workspace",a.tenantId).eq("sequence",e.sequence).is("delivered_at",null);
      if (result.error) throw new Error("Receipt not recorded.");
    }
    return data.length;
  });
}

export async function retryDelivery(a: Actor) {
  requireAdmin(a);
  return flush(a);
}
