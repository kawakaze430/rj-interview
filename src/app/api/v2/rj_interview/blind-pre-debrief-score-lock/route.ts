import {
  DomainError,
  type CoreExecutionStatus,
} from "../../../../../../core/shared/production_kernel";
import {
  authenticateServerRequest,
  noStoreJson,
  type AuthLookupPort,
} from "@/lib/server-auth-guard";
import { BlindScoreLockService } from "../../../../../../scoring/blind-score-lock/blind_pre_debrief_score_lock_service";
import { BLIND_SCORE_LOCK_FEATURE_ID } from "../../../../../../scoring/blind-score-lock/blind_pre_debrief_score_lock_schema";

export const runtime = "nodejs";

const VALID_STATUSES = new Set<CoreExecutionStatus>([
  "PENDING",
  "RUNNING",
  "COMPLETED",
  "DEGRADED",
  "FAILED",
]);

function handleRouteError(error: unknown): Response {
  if (error instanceof DomainError) {
    const headers: Record<string, string> = {};
    if (error.status === 429) {
      headers["Retry-After"] = "60";
    }
    return noStoreJson(
      { error: error.message, code: error.code, featureId: BLIND_SCORE_LOCK_FEATURE_ID },
      { status: error.status, headers },
    );
  }
  return noStoreJson(
    { error: "Internal server error", code: "INTERNAL_ERROR", featureId: BLIND_SCORE_LOCK_FEATURE_ID },
    { status: 500 },
  );
}

export function createBlindScoreLockRouteHandlers(deps?: {
  service?: BlindScoreLockService;
  authLookup?: AuthLookupPort;
}) {
  const service = deps?.service ?? new BlindScoreLockService();

  return {
    async GET(request: Request): Promise<Response> {
      try {
        const auth = await authenticateServerRequest(request, {
          requiredPermission: "core:read",
          lookup: deps?.authLookup,
        });
        if (!auth.ok) return auth.response;

        const url = new URL(request.url);
        const id = url.searchParams.get("id");
        const viewer = url.searchParams.get("viewer") ?? undefined;
        if (id) {
          const row = await service.getById(auth.principal.tenantId, id, viewer);
          return noStoreJson({ data: row }, { status: 200 });
        }

        const rawLimit = Number(url.searchParams.get("limit") ?? "50");
        const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(1, rawLimit), 100) : 50;
        const rawStatus = url.searchParams.get("status") as CoreExecutionStatus | null;
        const status = rawStatus && VALID_STATUSES.has(rawStatus) ? rawStatus : undefined;
        const search = url.searchParams.get("q") ?? undefined;

        const rows = await service.list(auth.principal.tenantId, limit, {
          status,
          search,
          viewerInterviewerId: viewer,
        });
        return noStoreJson({ data: rows, count: rows.length }, { status: 200 });
      } catch (error) {
        return handleRouteError(error);
      }
    },

    async POST(request: Request): Promise<Response> {
      try {
        const auth = await authenticateServerRequest(request, {
          requiredPermission: "core:write",
          lookup: deps?.authLookup,
        });
        if (!auth.ok) return auth.response;

        const body = (await request.json().catch(() => null)) as unknown;
        if (!body || typeof body !== "object") {
          throw new DomainError("INVALID_JSON", "Request body must be valid JSON", 400);
        }

        const result = await service.create(body, {
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
          idempotencyKey: request.headers.get("Idempotency-Key") ?? undefined,
        });

        return noStoreJson(
          { data: result.row, replayed: result.replayed, event: result.event },
          { status: result.replayed ? 200 : 201 },
        );
      } catch (error) {
        return handleRouteError(error);
      }
    },

    async PATCH(request: Request): Promise<Response> {
      try {
        const auth = await authenticateServerRequest(request, {
          requiredPermission: "core:write",
          lookup: deps?.authLookup,
        });
        if (!auth.ok) return auth.response;

        const body = (await request.json().catch(() => null)) as unknown;
        if (!body || typeof body !== "object") {
          throw new DomainError("INVALID_JSON", "Request body must be valid JSON", 400);
        }

        const result = await service.update(body, {
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
        });

        return noStoreJson({ data: result.row, event: result.event }, { status: 200 });
      } catch (error) {
        return handleRouteError(error);
      }
    },

    async DELETE(request: Request): Promise<Response> {
      try {
        const auth = await authenticateServerRequest(request, {
          requiredPermission: "core:delete",
          lookup: deps?.authLookup,
        });
        if (!auth.ok) return auth.response;

        const url = new URL(request.url);
        let id = url.searchParams.get("id");
        if (!id) {
          const body = (await request.json().catch(() => null)) as { id?: string } | null;
          id = body?.id ?? null;
        }
        if (!id) {
          throw new DomainError("VALIDATION_ERROR", "Missing id parameter", 400);
        }

        const deleted = await service.delete(auth.principal.tenantId, id);
        if (!deleted) {
          throw new DomainError("NOT_FOUND", `Record ${id} not found`, 404);
        }
        return noStoreJson({ deleted: true, id }, { status: 200 });
      } catch (error) {
        return handleRouteError(error);
      }
    },
  };
}

const defaultHandlers = createBlindScoreLockRouteHandlers();
export const GET = defaultHandlers.GET;
export const POST = defaultHandlers.POST;
export const PATCH = defaultHandlers.PATCH;
export const DELETE = defaultHandlers.DELETE;
