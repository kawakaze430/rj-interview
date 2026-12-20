import crypto from "node:crypto";
import type { AuthLookupPort } from "@/lib/server-auth-guard";
import { authenticateServerRequest, noStoreJson } from "@/lib/server-auth-guard";
import { createCodingWhiteboardSupabaseRepository } from "../../../../../../core/coding/coding_whiteboard_system_design_sim_adapter";
import type { WhiteboardStatePayload } from "../../../../../../core/coding/coding_whiteboard_system_design_sim_schema";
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
          session,
        });
      }

      const sessions = await service.list(auth.principal, limit);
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
        sessions,
      });
    } catch (error) {
      return handleRouteError(error);
    }
  }

  async function POST(request: Request): Promise<Response> {
    const auth = await authenticateServerRequest(request, {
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

      const result = await service.createSession(
        auth.principal,
        body,
        idempotencyKey,
      );

      if (isSseRequested(request)) {
        return buildSseProgressResponse([
          {
            event: "session_initializing",
            data: {
              featureId: CODING_WHITEBOARD_FEATURE_ID,
              idempotencyKey,
            },
          },
          {
            event: "session_created",
            data: {
              session: result.row,
              idempotentReplay: result.idempotentReplay,
              degraded: result.degraded,
              event: result.event,
            },
          },
          {
            event: "done",
            data: {
              status: result.degraded ? "degraded" : "completed",
              id: result.row.id,
            },
          },
        ]);
      }

      return noStoreJson(
        {
          featureId: CODING_WHITEBOARD_FEATURE_ID,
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
      requiredPermission: "core:write",
      lookup: deps.authLookup,
    });
    if (!auth.ok) return auth.response;

    try {
      const body = await parseJsonBody(request);
      const result = await service.applyDelta(auth.principal, body);

      if (isSseRequested(request)) {
        return buildSseProgressResponse([
          {
            event: "delta_reconciling",
            data: {
              featureId: CODING_WHITEBOARD_FEATURE_ID,
              sessionId: result.row.id,
              causalOrder: result.deltaResult.causalOrder,
            },
          },
          {
            event: "delta_applied",
            data: {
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
            },
          },
          {
            event: "done",
            data: {
              status: result.degraded ? "degraded" : "completed",
              id: result.row.id,
              version: result.row.version,
            },
          },
        ]);
      }

      return noStoreJson({
        featureId: CODING_WHITEBOARD_FEATURE_ID,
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
