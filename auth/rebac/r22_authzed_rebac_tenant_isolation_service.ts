import { randomUUID } from "node:crypto";
import type { AuthenticatedPrincipal } from "@/lib/server-auth-guard";
import { DomainError, buildCloudEvent, computeSha256Hex, type CoreStateRow } from "../../core/shared/production_kernel";
import { createAtomicUsageStateRepository } from "../../core/shared/supabase_state_repository";
import { z } from "zod";
import { CreateRebacCheckSchema, UpdateRebacCheckSchema, type RebacCheckPayload as Payload } from "./r22_authzed_rebac_tenant_isolation_schema";
import { authorize, refresh } from "./r22_authzed_rebac_tenant_isolation_adapter";

const table = "rj_interview_reliability_incidents_f09";
const repository = createAtomicUsageStateRepository<Payload>(table);
const eventType = "com.vitatalent.r04.r22_authzed_rebac_tenant_isolation.v1";
const source = "/api/v2/rj_interview/r22-authzed-rebac-tenant-isolation";
type Row = CoreStateRow<Payload>;

export const listFilter = z.strictObject({
  q: z.string().trim().min(1).max(200).optional(),
  status: z.enum(["PENDING","RUNNING","COMPLETED","DEGRADED","FAILED"]).optional(),
  limit: z.string().regex(/^(?:[1-9][0-9]?|100)$/).default("50"),
});

async function owned(actor: AuthenticatedPrincipal, id: string) {
  const row = await repository.findById(actor.tenantId,z.uuid().parse(id));
  if (!row || row.actor_id !== actor.actorId) throw new DomainError("NOT_FOUND","Record not found.",404);
  return row;
}

export async function read(actor: AuthenticatedPrincipal, query: URLSearchParams) {
  if (query.has("id")) {
    const row = await owned(actor,query.get("id") ?? "");
    return {data:await view(row,actor)};
  }
  const {limit,status,q} = listFilter.parse(Object.fromEntries(query));
  const {supabaseAdmin} = await import("@/lib/supabase/admin");
  let select = supabaseAdmin.from(table)
    .select("id,tenant_id,actor_id,status,payload_json,version,audit_checksum,created_at,updated_at")
    .eq("tenant_id",actor.tenantId).eq("actor_id",actor.actorId);
  if (status) select = select.eq("status",status);
  if (q) {
    const phrase = "%" + q.replace(/[\\%_]/g,"\\$&") + "%";
    select = select.ilike("payload_json->>decisionReason",phrase);
  }
  const {data,error} = await select.order("updated_at",{ascending:false}).order("id").limit(Number(limit));
  if (error || !data) throw new DomainError("UNAVAILABLE","Could not list your records.",503);
  return {data:data.map(historical),count:data.length};
}

function historical(row:Row) {
  return {...row,payload_json:{...row.payload_json,allowed:false,zedToken:"",
    decisionReason:"History only. Request the individual check for a fresh decision."}};
}
async function view(row:Row,actor:AuthenticatedPrincipal) {
  const current=await refresh(actor,row.payload_json);
  return {...historical(row), currentDecision:current};
}

function result(row: Row,replayed: boolean) {
  return { data:row, replayed, event: buildCloudEvent({
    source,type:eventType,tenantId:row.tenant_id,subject:row.id,auditChecksum:row.audit_checksum,
    data:{id:row.id,version:row.version,status:row.status},
  }) };
}

export async function create(actor: AuthenticatedPrincipal, raw: unknown, header: string | null) {
  const input = CreateRebacCheckSchema.parse(raw);
  const {tenantId,actorId} = actor;
  const requestFingerprint = computeSha256Hex({actorId,tenantId,input});
  const key = header === null ? requestFingerprint : z.string().trim().min(1).max(200).parse(header);
  const id = randomUUID();
  const payload=await authorize(actor,input);
  const status = payload.degradedMode ? "DEGRADED" : "COMPLETED";
  const {row,replayed} = await repository.insertWithUsage({
    id,tenant_id:tenantId,actor_id:actorId,idempotency_key:key,status,payload_json:payload,
    audit_checksum:computeSha256Hex({tenantId,actorId,id,version:1,status,payload}),
  },{units:1,eventType,requestFingerprint});
  if(replayed) {
    const fresh=await view(row,actor);
    return {...result(historical(row),true), currentDecision:fresh.currentDecision};
  }
  return result(row,false);
}

async function commit(actor: AuthenticatedPrincipal, row: Row, payload: Payload | null) {
  const {supabaseAdmin} = await import("@/lib/supabase/admin");
  const {data,error} = await supabaseAdmin.rpc("r04_f09_change",{
    p_tenant:actor.tenantId,p_actor:actor.actorId,p_id:row.id,p_version:row.version,p_body:payload,
    p_digest:computeSha256Hex({id:row.id,previous:row.audit_checksum,version:row.version+1,payload}),
  });
  if (error?.code === "P0409") throw new DomainError("VERSION_CONFLICT","Reload before retrying.",409);
  if (error?.code === "42501") throw new DomainError("FORBIDDEN","Workspace access required.",403);
  if (error || !data) throw new DomainError("WRITE_FAILED","Change could not be saved.",503);
  return data as Row;
}

export async function update(actor: AuthenticatedPrincipal,raw: unknown) {
  const input = UpdateRebacCheckSchema.parse(raw);
  const row = await owned(actor,input.id);
  if (row.version !== input.expectedVersion) throw new DomainError("VERSION_CONFLICT","Reload before retrying.",409);
  const payload=await refresh(actor,row.payload_json,input);
  return result(await commit(actor,row,payload),false);
}

export async function remove(actor: AuthenticatedPrincipal,query: URLSearchParams) {
  const row = await owned(actor,query.get("id") ?? "");
  if (query.has("expectedVersion") && Number(query.get("expectedVersion")) !== row.version)
    throw new DomainError("VERSION_CONFLICT","Reload before retrying.",409);
  await commit(actor,row,null);
  return {deleted:true,id:row.id};
}
