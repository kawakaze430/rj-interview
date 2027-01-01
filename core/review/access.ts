import { z } from "zod";
import { computeHmacSha256Hex, DomainError, TenantCircuitBreaker, timingSafeEqualHex,
  type CoreExecutionStatus, type CoreStateRow } from "../shared/production_kernel";
import { type CoreStateTableName } from "../shared/supabase_state_repository";
import { getValidatedSigningSecret, type AuthenticatedPrincipal } from "@/lib/server-auth-guard";

export type Actor = AuthenticatedPrincipal;
export const uid = z.string().regex(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/);
export const label = z.string().trim().min(1).max(120);
export const revision = { id: uid, expectedVersion: z.number().int().positive().max(2147483646) };
export const query = z.strictObject({
  id: uid.optional(), q: label.optional(), limit: z.coerce.number().int().min(1).max(100).default(50),
  status: z.enum(["PENDING", "RUNNING", "COMPLETED", "DEGRADED", "FAILED"]).optional(),
});

export function requireAccess(allowed: boolean): asserts allowed {
  if (!allowed) throw new DomainError("FORBIDDEN", "This operation is restricted.", 403);
}
export function requireAdmin(a: Actor) {
  requireAccess(a.role === "ADMIN" || a.role === "OWNER");
}
export function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new DomainError("CONFLICT", message, 409);
}

export interface Review<T> {
  format: "review.v1";
  label: string;
  key: string | null;
  readers: string[];
  by: string;
  role: string;
  value: T;
}
export type RecordRow<T> = CoreStateRow<Review<T>>;
export type Stamp<T> = Pick<RecordRow<T>, "tenant_id" | "actor_id" | "id" | "status" | "version" | "payload_json">;
export function sign<T>(table: CoreStateTableName, row: Stamp<T>, key = getValidatedSigningSecret()) {
  const { tenant_id, actor_id, id, status, version, payload_json } = row;
  return computeHmacSha256Hex({ table, tenant_id, actor_id, id, status, version, payload_json }, key);
}
export function verify<T>(table: CoreStateTableName, row: RecordRow<T>, a: Actor) {
  const doc = row.payload_json;
  requireAccess(row.tenant_id === a.tenantId && doc.format === "review.v1" && doc.readers.includes(a.actorId));
  const previous = process.env.RJ_INTERVIEW_PREVIOUS_SIGNING_SECRET?.trim();
  if (!timingSafeEqualHex(sign(table, row), row.audit_checksum) &&
      !(previous && previous.length >= 32 && timingSafeEqualHex(sign(table, row, previous), row.audit_checksum))) {
    throw new DomainError("UNVERIFIED", "This revision could not be verified.", 503);
  }
  return doc.value;
}

// Business conflicts, bad inputs and denied operations must never trip the provider breaker.
export async function persisted<T>(table: CoreStateTableName, a: Actor, work: () => Promise<T>): Promise<T> {
  const result = await TenantCircuitBreaker.shared("review." + table.slice(-3)).run(a.tenantId, async () => {
    try { return { ok: true as const, data: await work() }; }
    catch (error) {
      if (error instanceof DomainError && error.status < 500) return { ok: false as const, error };
      throw error;
    }
  });
  if (!result.ok) throw result.error;
  return result.data;
}

export async function readRows<T>(table: CoreStateTableName, a: Actor, filter: z.output<typeof query>) {
  const { supabaseAdmin } = await import("@/lib/supabase/admin");
  const { data, error } = await supabaseAdmin.rpc("rj_review_read", {
    p_table: table, p_tenant: a.tenantId, p_actor: a.actorId, p_role: a.role,
    p_id: filter.id ?? null, p_status: filter.status ?? null, p_query: filter.q ?? null, p_limit: filter.limit,
  });
  requireAccess(error?.code !== "42501");
  if (error || !Array.isArray(data)) throw new DomainError("READ_FAILED", "Review data unavailable.", 503);
  const rows = data as RecordRow<T>[];
  if (filter.id && !rows.length) throw new DomainError("NOT_FOUND", "Record unavailable.", 404);
  for (const row of rows) verify(table, row, a);
  return rows;
}

export async function commitChange<T>(table: CoreStateTableName, a: Actor, row: RecordRow<T>,
  payload_json: Review<T>, status: CoreExecutionStatus) {
  const { supabaseAdmin } = await import("@/lib/supabase/admin");
  const next = { payload_json, status, version: row.version + 1 };
  const { data, error } = await supabaseAdmin.from(table)
    .update({ ...next, audit_checksum: sign(table, { ...row, ...next }), updated_at: new Date().toISOString() })
    .eq("id", row.id).eq("tenant_id", a.tenantId).eq("version", row.version)
    .eq("audit_checksum", row.audit_checksum).select("*").maybeSingle();
  requireAccess(error?.code !== "42501");
  check(error?.code !== "P0409", "This revision is no longer current.");
  if (error) throw new DomainError("WRITE_FAILED", "Could not save this revision.", 503);
  check(data, "Another change committed first. Reload and review the new version.");
  return data as RecordRow<T>;
}
