import {
  authenticateServerRequest,
  noStoreJson,
  type AuthLookupPort,
} from "@/lib/server-auth-guard";
import {
  DomainError,
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
  type CoreStateRepository,
} from "../../../../../../core/shared/production_kernel";
import {
  deleteGraphEnrichmentQuerySchema,
  enrichGraphRequestSchema,
  listGraphEnrichmentQuerySchema,
  updateGraphEnrichmentSchema,
  type GraphEnrichmentPayload,
} from "../../../../../../ai/graph-rag/r42_lightrag_multi_hop_context_enrichment_schema";
import { createLightRagMultiHopContextEnrichmentService } from "../../../../../../ai/graph-rag/r42_lightrag_multi_hop_context_enrichment_service";

export interface GraphRagRouteDeps {
  repository?: CoreStateRepository<GraphEnrichmentPayload>;
  authLookup?: AuthLookupPort;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function handleRouteError(error: unknown): Response {
  if (error instanceof DomainError) {
    const headers: Record<string, string> = {};
    if (error.status === 429 && error.details?.retryAfterSeconds !== undefined) {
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
        message: "An unexpected error occurred while processing graph enrichment.",
      },
    },
    { status: 500 },
  );
}

export function createGraphRagRouteHandlers(deps: GraphRagRouteDeps = {}): {
  GET: (request: Request) => Promise<Response>;
  POST: (request: Request) => Promise<Response>;
  PATCH: (request: Request) => Promise<Response>;
  DELETE: (request: Request) => Promise<Response>;
} {
  const service = createLightRagMultiHopContextEnrichmentService({
    repository: deps.repository,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
  });

  async function GET(request: Request): Promise<Response> {
    const auth = await authenticateServerRequest(request, {
      requiredPermission: "core:read",
      lookup: deps.authLookup,
    });
    if (!auth.ok) return auth.response;

    const url = new URL(request.url);
    const parsed = listGraphEnrichmentQuerySchema.safeParse({
      id: url.searchParams.get("id") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
    });
    if (!parsed.success) {
      return noStoreJson(
        {
          error: {
            code: "INVALID_QUERY",
            message: "Invalid query parameters.",
            details: { issues: parsed.error.issues },
          },
        },
        { status: 400 },
      );
    }

    try {
      if (parsed.data.id) {
        const row = await service.getById(
          auth.principal.tenantId,
          parsed.data.id,
        );
        return noStoreJson({ data: row }, { status: 200 });
      }

      const rows = await service.list(
        auth.principal.tenantId,
        parsed.data.limit,
      );
      return noStoreJson({ data: rows }, { status: 200 });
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

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return noStoreJson(
        {
          error: {
            code: "INVALID_JSON",
            message: "Request body must be valid JSON.",
          },
        },
        { status: 400 },
      );
    }

    const parsed = enrichGraphRequestSchema.safeParse(body);
    if (!parsed.success) {
      return noStoreJson(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Request payload failed validation.",
            details: { issues: parsed.error.issues },
          },
        },
        { status: 400 },
      );
    }

    const headerIdempotencyKey =
      request.headers.get("idempotency-key") ??
      request.headers.get("Idempotency-Key") ??
      undefined;

    try {
      const result = await service.enrich({
        tenantId: auth.principal.tenantId,
        actorId: auth.principal.actorId,
        request: parsed.data,
        idempotencyKey: headerIdempotencyKey,
      });

      return noStoreJson(
        {
          data: result.data,
          event: result.event,
          replayed: result.replayed,
        },
        { status: result.replayed ? 200 : 201 },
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

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return noStoreJson(
        {
          error: {
            code: "INVALID_JSON",
            message: "Request body must be valid JSON.",
          },
        },
        { status: 400 },
      );
    }

    const parsed = updateGraphEnrichmentSchema.safeParse(body);
    if (!parsed.success) {
      return noStoreJson(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Request payload failed validation.",
            details: { issues: parsed.error.issues },
          },
        },
        { status: 400 },
      );
    }

    try {
      const result = await service.update({
        tenantId: auth.principal.tenantId,
        actorId: auth.principal.actorId,
        request: parsed.data,
      });

      return noStoreJson(
        {
          data: result.data,
          event: result.event,
          replayed: result.replayed,
        },
        { status: 200 },
      );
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

    const url = new URL(request.url);
    const parsed = deleteGraphEnrichmentQuerySchema.safeParse({
      id: url.searchParams.get("id") ?? "",
    });
    if (!parsed.success) {
      return noStoreJson(
        {
          error: {
            code: "INVALID_QUERY",
            message: "Query parameter 'id' is required.",
            details: { issues: parsed.error.issues },
          },
        },
        { status: 400 },
      );
    }

    try {
      const result = await service.remove({
        tenantId: auth.principal.tenantId,
        id: parsed.data.id,
      });
      return noStoreJson({ data: result }, { status: 200 });
    } catch (error) {
      return handleRouteError(error);
    }
  }

  return { GET, POST, PATCH, DELETE };
}

const defaultHandlers = createGraphRagRouteHandlers();

export const GET = defaultHandlers.GET;
export const POST = defaultHandlers.POST;
export const PATCH = defaultHandlers.PATCH;
export const DELETE = defaultHandlers.DELETE;
