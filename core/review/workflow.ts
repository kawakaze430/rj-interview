import { randomUUID } from "node:crypto";
import { z } from "zod";
import { authenticateServerRequest, noStoreJson, getValidatedSigningSecret } from "@/lib/server-auth-guard";
import { buildCloudEvent, computeSha256Hex, DomainError, type CoreExecutionStatus } from "../shared/production_kernel";
import { createAtomicUsageStateRepository, type CoreStateTableName } from "../shared/supabase_state_repository";
import { type Actor, type RecordRow, type Review, check, commitChange, persisted, query, readRows,
  requireAccess, sign, uid, verify } from "./access";

type Awaitable<T> = T | Promise<T>;
export interface Workflow<C, P extends { id: string; expectedVersion: number }, T> {
  table: CoreStateTableName;
  create: z.ZodType<C>;
  patch: z.ZodType<P>;
  start: (input: C, actor: Actor) => Awaitable<T>;
  change: (value: T, input: P, actor: Actor, row: RecordRow<T>) => Awaitable<T>;
  describe: (value: T, owner: string) => {
    label: string; readers: string[]; status: CoreExecutionStatus; key?: string;
  };
  project: (value: T, actor: Actor, row: RecordRow<T>) => unknown;
  units?: (input: C) => number;
}

export function render<T>(row: RecordRow<T>, payload: unknown) {
  const { id, status, version, updated_at, created_at } = row;
  return { id, status, version, updated_at, created_at, title: row.payload_json.label, payload_json: payload };
}

export async function boundedBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader || request.headers.get("content-type")?.split(";")[0] !== "application/json") {
    throw new DomainError("INVALID_BODY", "Send a JSON request.", 400);
  }
  const parts: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 512 * 1024) {
      await reader.cancel();
      throw new DomainError("TOO_LARGE", "Request exceeds 512 KiB.", 413);
    }
    parts.push(value);
  }
  try { return JSON.parse(Buffer.concat(parts).toString("utf8")) as unknown; }
  catch { throw new DomainError("INVALID_JSON", "Invalid JSON.", 400); }
}

export function routes<C, P extends { id: string; expectedVersion: number }, T>(spec: Workflow<C, P, T>) {
  const { table } = spec;
  const feature = "R04-F" + table.slice(-2);
  const repository = createAtomicUsageStateRepository<Review<T>>(table);
  function document(value: T, a: Actor, owner: string) {
    const { label, readers, key, status } = spec.describe(value, owner);
    const payload_json: Review<T> = {
      format: "review.v1", label, readers: [...new Set(readers)], key: key ?? null,
      by: a.actorId, role: a.role, value,
    };
    requireAccess(payload_json.readers.includes(a.actorId));
    return { payload_json, status };
  }
  async function project(row: RecordRow<T>, a: Actor) {
    const value = verify(table, row, a);
    return render(row, await spec.project(value, a, row));
  }
  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    try {
      const params = url.searchParams;
      for (const key of params.keys()) {
        if (params.getAll(key).length !== 1) throw new DomainError("INVALID_QUERY", "Repeated parameter.", 400);
      }
      const workspaceId = uid.optional().parse(params.get("workspace") ?? undefined);
      const read = request.method === "GET";
      const auth = await authenticateServerRequest(request, { requiredPermission: read ? "core:read" : "core:write",
        explicitWorkspace: true, workspaceId });
      if (!auth.ok) return auth.response;
      const a = auth.principal;
      requireAccess(a.role !== "VIEWER");
      getValidatedSigningSecret();
      params.delete("workspace");
      // Never select a peer identity from the query string.
      params.delete("viewer");
      if (read) {
        const filter = query.parse(Object.fromEntries(params));
        const rows = await persisted(table, a, () => readRows<T>(table, a, filter));
        const visible = await Promise.all(rows.map(row => project(row, a)));
        return noStoreJson(filter.id ? { data: visible[0] } : { data: visible, count: visible.length });
      }
      if (params.size) throw new DomainError("INVALID_QUERY", "Unexpected mutation parameter.", 400);
      const raw = await boundedBody(request);
      const creating = request.method === "POST";
      let row: RecordRow<T>;
      let replayed = false;
      if (creating) {
        const key = z.string().trim().min(1).max(160).regex(/^[\w.:-]+$/).parse(request.headers.get("idempotency-key"));
        const input = spec.create.parse(raw);
        const value = await spec.start(input, a);
        const state = { id: randomUUID(), tenant_id: a.tenantId, actor_id: a.actorId, idempotency_key: key,
          ...document(value, a, a.actorId) };
        const usage = { units: spec.units?.(input) ?? 1, eventType: "studio." + feature + ".created",
          requestFingerprint: computeSha256Hex({ feature, actor: a.actorId, tenant: a.tenantId, input }) };
        const result = await persisted(table, a, () => repository.insertWithUsage({
          ...state, audit_checksum: sign(table, { ...state, version: 1 }),
        }, usage));
        row = result.row;
        replayed = result.replayed;
      } else {
        const input = spec.patch.parse(raw);
        const [before] = await persisted(table, a, () => readRows<T>(table, a, { id: input.id, limit: 1 }));
        check(before.version === input.expectedVersion, "Revision changed. Reload before editing.");
        const value = await spec.change(before.payload_json.value, input, a, before);
        const next = document(value, a, before.actor_id);
        row = await persisted(table, a, () => commitChange(table, a, before, next.payload_json, next.status));
      }
      const data = await project(row, a);
      // Events contain only a revision notification, never the stored document.
      const event = buildCloudEvent({ source: url.pathname, type: "studio." + feature + ".saved",
        subject: row.id, tenantId: a.tenantId, auditChecksum: row.audit_checksum, data: { id: row.id, version: row.version } });
      return noStoreJson({ data, replayed, event }, { status: creating && !replayed ? 201 : 200 });
    } catch (error) {
      if (error instanceof z.ZodError) {
        const field = error.issues[0]?.path.join(".") || "request";
        return noStoreJson({ error: { code: "INVALID", message: "Check " + field + " and try again." } }, { status: 400 });
      }
      if (error instanceof DomainError) {
        return noStoreJson({ error: { code: error.code, message: error.message } }, { status: error.status });
      }
      return noStoreJson({ error: { code: "UNAVAILABLE", message: "Review service unavailable." } }, { status: 503 });
    }
  }
  return { GET: handle, POST: handle, PATCH: handle };
}
