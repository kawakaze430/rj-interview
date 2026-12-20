import crypto from "node:crypto";
import {
  authenticateServerRequest,
  noStoreJson,
  type AuthLookupPort,
} from "@/lib/server-auth-guard";
import {
  buildSseProgressResponse,
  DomainError,
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
  type CoreStateRepository,
} from "../../../../../../core/shared/production_kernel";
import { createHybridSearchSupabaseRepository } from "../../../../../../search/meili/r24_hybrid_lexical_vector_search_adapter_adapter";
import {
  CreateHybridSearchSchema,
  DeleteHybridSearchSchema,
  UpdateHybridSearchSchema,
  type HybridSearchPayload,
} from "../../../../../../search/meili/r24_hybrid_lexical_vector_search_adapter_schema";
import { R24HybridSearchService } from "../../../../../../search/meili/r24_hybrid_lexical_vector_search_adapter_service";

function handleRouteError(err: unknown): Response {
  if (err instanceof DomainError) {
    return noStoreJson(
      {
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        },
      },
      {
        status: err.status,
        headers:
          err.status === 429 && typeof err.details?.retryAfterSeconds === "number"
            ? { "Retry-After": String(err.details.retryAfterSeconds) }
            : undefined,
      },
    );
  }
  return noStoreJson(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: err instanceof Error ? err.message : "Unexpected internal error.",
      },
    },
    { status: 500 },
  );
}

export function createHybridSearchRouteHandlers(deps?: {
  repository?: CoreStateRepository<HybridSearchPayload>;
  authLookup?: AuthLookupPort;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}) {
  const repository = deps?.repository ?? createHybridSearchSupabaseRepository();
  const service = new R24HybridSearchService({
    repository,
    circuitBreaker: deps?.circuitBreaker,
    rateLimiter: deps?.rateLimiter,
  });

  async function GET(request: Request): Promise<Response> {
    const auth = await authenticateServerRequest(request, {
      requiredPermission: "core:read",
      lookup: deps?.authLookup,
    });
    if (!auth.ok) return auth.response;

    try {
      const url = new URL(request.url);
      const id = url.searchParams.get("id");
      if (id) {
        const record = await service.getById(auth.principal, id);
        return noStoreJson({ data: record }, { status: 200 });
      }
      const limit = Number(url.searchParams.get("limit") ?? "50");
      const items = await service.list(
        auth.principal,
        Number.isFinite(limit) ? limit : 50,
      );
      return noStoreJson({ data: items, count: items.length }, { status: 200 });
    } catch (err) {
      return handleRouteError(err);
    }
  }

  async function POST(request: Request): Promise<Response> {
    const auth = await authenticateServerRequest(request, {
      requiredPermission: "core:write",
      lookup: deps?.authLookup,
    });
    if (!auth.ok) return auth.response;

    try {
      const body = await request.json().catch(() => null);
      const parsed = CreateHybridSearchSchema.safeParse(body);
      if (!parsed.success) {
        return noStoreJson(
          {
            error: {
              code: "VALIDATION_ERROR",
              message: "Invalid R24 Hybrid Search payload.",
              issues: parsed.error.issues,
            },
          },
          { status: 400 },
        );
      }

      const idempotencyKey =
        request.headers.get("idempotency-key")?.trim() || crypto.randomUUID();
      const result = await service.search(
        auth.principal,
        parsed.data,
        idempotencyKey,
      );

      const url = new URL(request.url);
      const wantsSse =
        url.searchParams.get("stream") === "sse" ||
        request.headers.get("accept")?.includes("text/event-stream");
      if (wantsSse) {
        return buildSseProgressResponse([
          { event: "progress", data: { stage: "rrf_ranked", percent: 50 } },
          {
            event: "completed",
            data: {
              replayed: result.replayed,
              record: result.record,
              event: result.event,
            },
          },
        ]);
      }

      return noStoreJson(
        { data: result.record, event: result.event, replayed: result.replayed },
        { status: result.replayed ? 200 : 201 },
      );
    } catch (err) {
      return handleRouteError(err);
    }
  }

  async function PATCH(request: Request): Promise<Response> {
    const auth = await authenticateServerRequest(request, {
      requiredPermission: "core:write",
      lookup: deps?.authLookup,
    });
    if (!auth.ok) return auth.response;

    try {
      const body = await request.json().catch(() => null);
      const parsed = UpdateHybridSearchSchema.safeParse(body);
      if (!parsed.success) {
        return noStoreJson(
          {
            error: {
              code: "VALIDATION_ERROR",
              message: "Invalid search checkpoint update payload.",
              issues: parsed.error.issues,
            },
          },
          { status: 400 },
        );
      }
      const result = await service.updateCheckpoint(auth.principal, parsed.data);
      return noStoreJson(
        { data: result.record, event: result.event },
        { status: 200 },
      );
    } catch (err) {
      return handleRouteError(err);
    }
  }

  async function DELETE(request: Request): Promise<Response> {
    const auth = await authenticateServerRequest(request, {
      requiredPermission: "core:delete",
      lookup: deps?.authLookup,
    });
    if (!auth.ok) return auth.response;

    try {
      const url = new URL(request.url);
      const idParam = url.searchParams.get("id");
      const rawBody = idParam ? { id: idParam } : await request.json().catch(() => null);
      const parsed = DeleteHybridSearchSchema.safeParse(rawBody);
      if (!parsed.success) {
        return noStoreJson(
          {
            error: {
              code: "VALIDATION_ERROR",
              message: "Valid UUID 'id' is required to delete search checkpoint.",
              issues: parsed.error.issues,
            },
          },
          { status: 400 },
        );
      }
      await service.remove(auth.principal, parsed.data.id);
      return noStoreJson({ deleted: true, id: parsed.data.id }, { status: 200 });
    } catch (err) {
      return handleRouteError(err);
    }
  }

  return { GET, POST, PATCH, DELETE };
}

const defaultHandlers = createHybridSearchRouteHandlers();
export const GET = defaultHandlers.GET;
export const POST = defaultHandlers.POST;
export const PATCH = defaultHandlers.PATCH;
export const DELETE = defaultHandlers.DELETE;
