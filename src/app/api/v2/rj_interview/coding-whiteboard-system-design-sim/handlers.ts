import crypto from "node:crypto";
import type { AuthLookupPort } from "@/lib/server-auth-guard";
import { authenticateServerRequest, noStoreJson } from "@/lib/server-auth-guard";
import { createCodingWhiteboardSupabaseRepository } from "../../../../../../core/coding/coding_whiteboard_system_design_sim_adapter";
import { ApplyWhiteboardDeltaSchema, CreateWhiteboardSessionSchema, type WhiteboardStatePayload } from "../../../../../../core/coding/coding_whiteboard_system_design_sim_schema";
import {
  CODING_WHITEBOARD_FEATURE_ID,
  CodingWhiteboardSimService,
} from "../../../../../../core/coding/coding_whiteboard_system_design_sim_service";
import type {
  CoreStateRepository,
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../../../../../core/shared/production_kernel";
import {
  buildSseProgressResponse,
  DomainError,
} from "../../../../../../core/shared/production_kernel";

import {
  isWhiteboardSchemaV1,
  streamWhiteboardMutation,
} from "../../../../../../core/coding/whiteboard_mutation_stream";

export interface CodingWhiteboardRouteDeps {
  repository?: CoreStateRepository<WhiteboardStatePayload>;
  service?: CodingWhiteboardSimService;
  authLookup?: AuthLookupPort;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function handleRouteError(error: unknown): Response {
  if (error instanceof DomainError) {
    const headers: Record<string, string> = {};
    if (
      error.status === 429 &&
      typeof error.details?.retryAfterSeconds === "number"
    ) {
      headers["Retry-After"] = String(error.details.retryAfterSeconds);
    }
    return noStoreJson(
      {
        error: {
          code: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
        },
      },
      { status: error.status, headers },
    );
  }

  return noStoreJson(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: "Unexpected error processing coding whiteboard request.",
      },
    },
    { status: 500 },
  );
}

async function encodeStreamError(error: unknown): Promise<unknown> {
  if (error instanceof DomainError && error.status < 500) {
    return { error: { code: error.code, message: error.message, details: error.details } };
  }
  return { error: { code: "INTERNAL_ERROR", message: "Whiteboard mutation failed." } };
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new DomainError(
      "INVALID_JSON",
      "Request body must be valid JSON.",
      400,
    );
  }
}

function isSseRequested(request: Request): boolean {
  const url = new URL(request.url);
  return url.searchParams.get("stream") === "sse";
}

export function createCodingWhiteboardRouteHandlers(
  deps: CodingWhiteboardRouteDeps = {},
) {
  const service =
    deps.service ??
    new CodingWhiteboardSimService({
      repository:
        deps.repository ?? createCodingWhiteboardSupabaseRepository(),
      circuitBreaker: deps.circuitBreaker,
      rateLimiter: deps.rateLimiter,
    });

  async function GET(request: Request): Promise<Response> {
    const auth = await authenticateServerRequest(request, {
      explicitWorkspace: true,
      workspaceId: new URL(request.url).searchParams.get("workspace") ?? undefined,
      requiredPermission: "core:read",
      lookup: deps.authLookup,
    });
    if (!auth.ok) return auth.response;

    try {
      const url = new URL(request.url);
      const id = url.searchParams.get("id")?.trim();
      const limitParam = url.searchParams.get("limit");
      const parsedLimit = limitParam ? Number.parseInt(limitParam, 10) : 50;
      const limit = Number.isFinite(parsedLimit) ? parsedLimit : 50;

      if (id) {
        const session = await service.getById(auth.principal, id);
        if (isSseRequested(request)) {
          return buildSseProgressResponse([
            {
              event: "session_snapshot",
              data: {
                featureId: CODING_WHITEBOARD_FEATURE_ID,
                session,
              },
            },
            {
              event: "done",
              data: { status: "ok", id: session.id, version: session.version },
            },
          ]);
        }
        return noStoreJson({
          featureId: CODING_WHITEBOARD_FEATURE_ID,
          data: session,
          session,
        });
      }

      const sessions = await service.list(auth.principal, limit, studioListFilters(url));
      if (isSseRequested(request)) {
        return buildSseProgressResponse([
          {
            event: "sessions_listed",
            data: {
              featureId: CODING_WHITEBOARD_FEATURE_ID,
              count: sessions.length,
              sessions,
            },
          },
          {
            event: "done",
            data: { status: "ok", count: sessions.length },
          },
        ]);
      }

      return noStoreJson({
        featureId: CODING_WHITEBOARD_FEATURE_ID,
        count: sessions.length,
        data: sessions,
        sessions,
      });
    } catch (error) {
      return handleRouteError(error);
    }
  }

  async function POST(request: Request): Promise<Response> {
    const auth = await authenticateServerRequest(request, {
      explicitWorkspace: true,
      workspaceId: new URL(request.url).searchParams.get("workspace") ?? undefined,
      requiredPermission: "core:write",
      lookup: deps.authLookup,
    });
    if (!auth.ok) return auth.response;

    try {
      const body = await parseJsonBody(request);
      const headerKey =
        request.headers.get("idempotency-key") ??
        request.headers.get("Idempotency-Key");
      const idempotencyKey =
        headerKey && headerKey.trim().length > 0
          ? headerKey.trim()
          : crypto.randomUUID();

      if (!isWhiteboardSchemaV1(body)) {
        throw new DomainError("UNSUPPORTED_SCHEMA_VERSION", "Whiteboard schemaVersion must be 1.", 400);
      }
      if (isSseRequested(request)) {
        const session = CreateWhiteboardSessionSchema.safeParse(body);
        if (!session.success) {
          throw new DomainError("VALIDATION_ERROR", "Invalid coding whiteboard session payload.", 400, {
            issues: session.error.issues,
          });
        }
        return streamWhiteboardMutation(
          { event: "session_initializing", data: { featureId: CODING_WHITEBOARD_FEATURE_ID, idempotencyKey } },
          async (emit) => {
            const result = await service.createSession(auth.principal, body, idempotencyKey);
            emit({ event: "session_created", data: {
              session: result.row, idempotentReplay: result.idempotentReplay,
              degraded: result.degraded, event: result.event,
            } });
            emit({ event: "done", data: {
              status: result.degraded ? "degraded" : "completed", id: result.row.id,
            } });
          },
          encodeStreamError,
        );
      }
      const result = await service.createSession(auth.principal, body, idempotencyKey);
      return noStoreJson(
        {
          featureId: CODING_WHITEBOARD_FEATURE_ID,
          data: result.row,
          session: result.row,
          idempotentReplay: result.idempotentReplay,
          degraded: result.degraded,
          event: result.event,
        },
        { status: result.idempotentReplay ? 200 : 201 },
      );
    } catch (error) {
      return handleRouteError(error);
    }
  }

  async function PATCH(request: Request): Promise<Response> {
    const auth = await authenticateServerRequest(request, {
      explicitWorkspace: true,
      workspaceId: new URL(request.url).searchParams.get("workspace") ?? undefined,
      requiredPermission: "core:write",
      lookup: deps.authLookup,
    });
    if (!auth.ok) return auth.response;

    try {
      const body = await parseJsonBody(request);
      if (!isWhiteboardSchemaV1(body)) {
        throw new DomainError("UNSUPPORTED_SCHEMA_VERSION", "Whiteboard schemaVersion must be 1.", 400);
      }
      if (isSseRequested(request)) {
        // Validate the mutation before admitting it to the stream.
        const delta = ApplyWhiteboardDeltaSchema.safeParse(body);
        if (!delta.success) {
          throw new DomainError("VALIDATION_ERROR", "Invalid whiteboard delta payload.", 400, {
            issues: delta.error.issues,
          });
        }
        return streamWhiteboardMutation(
          { event: "delta_reconciling", data: { featureId: CODING_WHITEBOARD_FEATURE_ID, sessionId: delta.data.id } },
          async (emit) => {
            const result = await service.applyDelta(auth.principal, body);
            const deltaResult = {
              appliedOperations: result.deltaResult.appliedOperations,
              skippedOperations: result.deltaResult.skippedOperations,
              prunedTombstones: result.deltaResult.prunedTombstones,
              compacted: result.deltaResult.compacted,
              snapshotChecksum: result.deltaResult.snapshotChecksum,
              degradedFallbackUsed: result.deltaResult.degradedFallbackUsed,
              causalOrder: result.deltaResult.causalOrder,
            };
            emit({ event: "delta_applied", data: {
              session: result.row, deltaResult, degraded: result.degraded, event: result.event,
            } });
            emit({ event: "done", data: {
              status: result.degraded ? "degraded" : "completed",
              id: result.row.id, version: result.row.version,
            } });
          },
          encodeStreamError,
        );
      }
      const result = await service.applyDelta(auth.principal, body);
      return noStoreJson({
        featureId: CODING_WHITEBOARD_FEATURE_ID,
        data: result.row,
        session: result.row,
        deltaResult: {
          appliedOperations: result.deltaResult.appliedOperations,
          skippedOperations: result.deltaResult.skippedOperations,
          prunedTombstones: result.deltaResult.prunedTombstones,
          compacted: result.deltaResult.compacted,
          snapshotChecksum: result.deltaResult.snapshotChecksum,
          degradedFallbackUsed: result.deltaResult.degradedFallbackUsed,
          causalOrder: result.deltaResult.causalOrder,
        },
        degraded: result.degraded,
        event: result.event,
      });
    } catch (error) {
      return handleRouteError(error);
    }
  }

  async function DELETE(request: Request): Promise<Response> {
    const auth = await authenticateServerRequest(request, {
      explicitWorkspace: true,
      workspaceId: new URL(request.url).searchParams.get("workspace") ?? undefined,
      requiredPermission: "core:delete",
      lookup: deps.authLookup,
    });
    if (!auth.ok) return auth.response;

    try {
      const url = new URL(request.url);
      let id = url.searchParams.get("id")?.trim() ?? "";
      if (!id) {
        const body = await parseJsonBody(request);
        if (
          body &&
          typeof body === "object" &&
          "id" in body &&
          typeof (body as { id?: unknown }).id === "string"
        ) {
          id = (body as { id: string }).id.trim();
        }
      }

      const result = await service.remove(auth.principal, id);
      return noStoreJson({
        featureId: CODING_WHITEBOARD_FEATURE_ID,
        deleted: result.deleted,
        id: result.id,
        event: result.event,
      });
    } catch (error) {
      return handleRouteError(error);
    }
  }

  return { GET, POST, PATCH, DELETE };
}

const defaultHandlers = createCodingWhiteboardRouteHandlers({
  repository: createCodingWhiteboardSupabaseRepository(),
});

export const GET = defaultHandlers.GET;
export const POST = defaultHandlers.POST;
export const PATCH = defaultHandlers.PATCH;
export const DELETE = defaultHandlers.DELETE;

export function studioListFilters(url: URL): {
  status?: import("../../../../../../core/shared/production_kernel").CoreExecutionStatus;
  search?: string;
} {
  const params = url.searchParams;
  const status = params.get("status");
  const search = params.get("q")?.trim();
  const limit = params.get("limit");
  if (["q", "status", "limit"].some((key) => params.getAll(key).length > 1) ||
      (limit !== null && !/^(?:[1-9][0-9]?|100)$/.test(limit)) ||
      (search && search.length > 200)) {
    throw new DomainError("INVALID_QUERY", "Expected one bounded search, status and limit.", 400);
  }
  if (status !== null && status !== "PENDING" && status !== "RUNNING" &&
      status !== "COMPLETED" && status !== "DEGRADED" && status !== "FAILED") {
    throw new DomainError("INVALID_QUERY", "Unknown execution status.", 400);
  }
  return { ...(status ? { status } : {}), ...(search ? { search } : {}) };
}
