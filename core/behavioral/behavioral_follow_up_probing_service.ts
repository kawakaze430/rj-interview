import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  buildCloudEvent, computeSha256Hex, DomainError, type CoreStateRow,
} from "../shared/production_kernel";
import type { AuthenticatedPrincipal } from "../../src/lib/server-auth-guard";
import {
  advanceBehavioralProbes, planBehavioralProbes, retrieveProbes,
  createBehavioralProbingSupabaseRepository,
} from "./behavioral_follow_up_probing_adapter";
import {
  CreateBehavioralProbingSchema, UpdateBehavioralProbingSchema,
  type BehavioralProbingPayload,
} from "./behavioral_follow_up_probing_schema";

export const BEHAVIORAL_PROBING_FEATURE_ID = "R04-F06";
export const BEHAVIORAL_PROBING_EVENT_TYPE = "com.vitatalent.r04.behavioral_follow_up_probing.v1";
const source = "/api/v2/rj_interview/behavioral-follow-up-probing";
const repository = createBehavioralProbingSupabaseRepository();
type PlanRow = CoreStateRow<BehavioralProbingPayload>;

export const filters = z.strictObject({
  status: z.enum(["PENDING","RUNNING","COMPLETED","DEGRADED","FAILED"]).optional(),
  q: z.string().trim().min(1).max(200).optional(),
  limit: z.string().regex(/^(?:[1-9][0-9]?|100)$/).default("50"),
  cursor: z.string().regex(/^[A-Za-z0-9_-]{1,512}$/).optional(),
});
const cursorSchema = z.strictObject({
  v: z.literal(1), at: z.iso.datetime({ offset: true }), id: z.uuid(), scope: z.string(),
});

export function pageCursor(encoded: string, scope: string) {
  try {
    const decoded = cursorSchema.parse(JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")));
    if (decoded.scope === scope) return decoded;
  } catch {
    // All malformed and out-of-scope cursors produce the same public error.
  }
  throw new DomainError("INVALID_CURSOR","Use a cursor for this workspace and search.",400);
}

export async function listPlans(principal: AuthenticatedPrincipal, query: z.infer<typeof filters>) {
  const { tenantId, actorId } = principal;
  const { status, q, cursor } = query;
  const scope = computeSha256Hex({tenantId, actorId, status: status ?? null, q: q ?? null});
  const after = cursor ? pageCursor(cursor,scope) : null;
  const limit = Number(query.limit);
  const { supabaseAdmin } = await import("@/lib/supabase/admin");
  let read = supabaseAdmin.from("rj_interview_core_f06_state_f06")
    .select("id,tenant_id,actor_id,status,version,payload_json,audit_checksum,created_at,updated_at")
    .eq("tenant_id",tenantId).eq("actor_id",actorId);
  if (status) read = read.eq("status",status);
  if (q) read = read.ilike("payload_json->>competency", "%" + q.replace(/[\\%_]/g, "\\$&") + "%");
  if (after) read = read.or("updated_at.lt." + after.at + ",and(updated_at.eq." + after.at + ",id.lt." + after.id + ")");
  const { data, error } = await read.order("updated_at",{ascending:false}).order("id",{ascending:false}).limit(limit+1);
  if (error || !data) throw new DomainError("UNAVAILABLE","Could not load your plans.",503);
  const rows = data.slice(0,limit);
  const last = rows.at(-1);
  return { data: rows, count: rows.length, nextCursor: last && data.length > limit
    ? Buffer.from(JSON.stringify({v:1,at:last.updated_at,id:last.id,scope})).toString("base64url") : null };
}

export async function ownedPlan(principal: AuthenticatedPrincipal, id: string) {
  const row = await repository.findById(principal.tenantId, z.uuid().parse(id));
  if (!row || row.actor_id !== principal.actorId) throw new DomainError("NOT_FOUND","Plan not found.",404);
  return row;
}

function result(row: PlanRow, replayed: boolean) {
  const event = buildCloudEvent({
    source, type: BEHAVIORAL_PROBING_EVENT_TYPE, subject: row.id,
    tenantId: row.tenant_id, auditChecksum: row.audit_checksum,
    data: { planId: row.payload_json.plan.planId, version: row.version, status: row.status },
  });
  return {data:row,event,replayed};
}

async function candidates(actor: AuthenticatedPrincipal, competency: string, text: string, degraded = false) {
  if (degraded) return { degraded: true, sources: [] };
  try {
    const sources = await retrieveProbes(actor.tenantId,actor.actorId,competency,text);
    return { degraded:false, sources };
  } catch {
    return { degraded:true, sources:[] };
  }
}

export async function createPlan(actor: AuthenticatedPrincipal, raw: unknown, key: string | null) {
  const input = CreateBehavioralProbingSchema.parse(raw);
  const { tenantId, actorId } = actor;
  // A caller may narrow the public corpus, never grant itself a private audience.
  if (input.accessBitmapTags?.some(tag => tag !== "standard" && tag !== "public")) {
    throw new DomainError("FORBIDDEN_SOURCE","Unsupported source scope.",403);
  }
  const fingerprint = computeSha256Hex({tenantId, actorId, input});
  const idempotency = key === null ? fingerprint : z.string().trim().min(1).max(200).parse(key);
  const { degraded, sources } = await candidates(actor,input.competency,
    [input.candidateAnswer,...input.candidateSignals].join(" "),input.simulateDegraded);
  const payload = planBehavioralProbes(input,degraded,"SEARCH_UNAVAILABLE",sources);
  const status = degraded ? "DEGRADED" : "COMPLETED";
  const id = randomUUID();
  const {row,replayed} = await repository.insertWithUsage({
    id, tenant_id:tenantId, actor_id:actorId, idempotency_key:idempotency,
    status, payload_json:payload, audit_checksum:computeSha256Hex({tenantId,actorId,id,version:1,status,payload}),
  }, {units:1,eventType:BEHAVIORAL_PROBING_EVENT_TYPE,requestFingerprint:fingerprint});
  return result(row,replayed);
}

async function mutate(actor: AuthenticatedPrincipal, row: PlanRow, payload: BehavioralProbingPayload | null) {
  const { supabaseAdmin } = await import("@/lib/supabase/admin");
  const status = payload?.degradedMode ? "DEGRADED" : "COMPLETED";
  const {data,error} = await supabaseAdmin.rpc("r04_f06_mutate",{
    p_tenant:actor.tenantId,p_actor:actor.actorId,p_id:row.id,p_version:row.version,
    p_payload:payload,p_status:status,p_units:1,
    p_checksum:computeSha256Hex({previous:row.audit_checksum,id:row.id,version:row.version+1,status,payload}),
  });
  if (error?.code === "P0409") throw new DomainError("VERSION_CONFLICT","Reload the plan before retrying.",409);
  if (error?.code === "42501") throw new DomainError("FORBIDDEN","Workspace permission required.",403);
  if (error || !data) throw new DomainError("WRITE_FAILED","Could not save the change.",503);
  return data;
}

export async function advancePlan(actor: AuthenticatedPrincipal, raw: unknown) {
  const input = UpdateBehavioralProbingSchema.parse(raw);
  if (!input.candidateFollowUpAnswer && input.reviewerNotes === undefined)
    throw new DomainError("EMPTY_UPDATE","Supply an answer or notes.",400);
  const row = await ownedPlan(actor,input.id);
  if (row.version !== input.expectedVersion) throw new DomainError("VERSION_CONFLICT","Reload the plan before retrying.",409);
  const current = row.payload_json;
  if (current.followUpHistory.length >= 64) throw new DomainError("ROUND_LIMIT","Start a new plan.",409);
  const {degraded,sources} = await candidates(actor,current.competency,
    [input.candidateFollowUpAnswer,current.candidateAnswer,...current.candidateSignals].join(" "),input.simulateDegraded);
  const payload = advanceBehavioralProbes(current,input,degraded,"SEARCH_UNAVAILABLE",sources);
  return result(await mutate(actor,row,payload),false);
}

export async function removePlan(actor: AuthenticatedPrincipal, id: string, revision: string | null) {
  const row = await ownedPlan(actor,id);
  if (revision !== null && z.coerce.number().int().positive().parse(revision) !== row.version)
    throw new DomainError("VERSION_CONFLICT","Reload the plan before deleting.",409);
  await mutate(actor,row,null);
  return {deleted:true,id};
}
