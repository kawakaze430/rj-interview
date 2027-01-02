import type { CoreStateRepository } from "../../../../../../core/shared/production_kernel";
import {
  buildSseProgressResponse,
  DomainError,
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../../../../../core/shared/production_kernel";
import type { TelemetryWindowPayload } from "../../../../../../telemetry/otel/r07_telemetry_error_usage_metering_hook_schema";
import { R07TelemetryMeteringService } from "../../../../../../telemetry/otel/r07_telemetry_error_usage_metering_hook_service";
import type { AuthLookupPort } from "../../../../../lib/server-auth-guard";
import {
  authenticateServerRequest,
  noStoreJson,
} from "../../../../../lib/server-auth-guard";

export interface TelemetryRouteHandlerDeps {
  repository?: CoreStateRepository<TelemetryWindowPayload>;
  authLookup?: AuthLookupPort;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function handleRouteError(error: unknown): Response {
  if (error instanceof DomainError) {
    return noStoreJson(
      {
        error: {
          code: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
        },
      },
      { status: error.status },
    );
  }

  return noStoreJson(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: "Unexpected error processing telemetry metering request.",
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

function enforceTenantRateLimit(
  rateLimiter: TenantTokenBucketLimiter,
  tenantId: string,
): Response | null {
  const result = rateLimiter.consume(tenantId);
  if (!result.allowed) {
    return noStoreJson(
      {
        error: {
          code: "RATE_LIMITED",
          message: "Tenant telemetry metering rate limit exceeded.",
          retryAfterSeconds: result.retryAfterSeconds,
        },
      },
      {
        status: 429,
        headers: {
          "Retry-After": String(result.retryAfterSeconds),
        },
      },
    );
  }
  return null;
}

export function createTelemetryRouteHandlers(
  deps: TelemetryRouteHandlerDeps = {},
) {
  const service = new R07TelemetryMeteringService({
    repository: deps.repository,
    circuitBreaker: deps.circuitBreaker,
  });
  const rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();

  async function GET(request: Request): Promise<Response> {
    const auth = await authenticateServerRequest(request, {
      requiredPermission: "core:read",
      lookup: deps.authLookup,
    });
    if (!auth.ok) return auth.response;

    const limited = enforceTenantRateLimit(rateLimiter, auth.principal.tenantId);
    if (limited) return limited;

    try {
      const url = new URL(request.url);
      const id = url.searchParams.get("id");
      const ctx = {
        tenantId: auth.principal.tenantId,
        actorId: auth.principal.actorId,
      };

      if (id) {
        const data = await service.getById(ctx, id);
        return noStoreJson({ data }, { status: 200 });
      }

      const limitParam = url.searchParams.get("limit");
      const parsedLimit = limitParam ? Number.parseInt(limitParam, 10) : 50;
      const limit = Number.isFinite(parsedLimit) ? parsedLimit : 50;
      const data = await service.list(ctx, limit);
      return noStoreJson({ data, count: data.length }, { status: 200 });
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

    const limited = enforceTenantRateLimit(rateLimiter, auth.principal.tenantId);
    if (limited) return limited;

    try {
      const body = await parseJsonBody(request);
      const idempotencyKey =
        request.headers.get("idempotency-key") ??
        request.headers.get("x-idempotency-key") ??
        undefined;

      const result = await service.ingestWindow(
        {
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
        },
        body,
        idempotencyKey,
      );

      const url = new URL(request.url);
      const wantsSse =
        request.headers.get("accept")?.includes("text/event-stream") === true ||
        url.searchParams.get("stream") === "sse";

      if (wantsSse) {
        return buildSseProgressResponse([
          {
            event: "telemetry.accepted",
            data: {
              id: result.data.id,
              serviceName: result.data.payload_json.serviceName,
              replayed: result.replayed,
            },
          },
          {
            event: "telemetry.completed",
            data: {
              data: result.data,
              event: result.event,
              replayed: result.replayed,
            },
          },
        ]);
      }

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

    const limited = enforceTenantRateLimit(rateLimiter, auth.principal.tenantId);
    if (limited) return limited;

    try {
      const body = await parseJsonBody(request);
      const result = await service.updateWindow(
        {
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
        },
        body,
      );

      return noStoreJson(
        {
          data: result.data,
          event: result.event,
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

    const limited = enforceTenantRateLimit(rateLimiter, auth.principal.tenantId);
    if (limited) return limited;

    try {
      const url = new URL(request.url);
      const queryId = url.searchParams.get("id");
      const input = queryId ? { id: queryId } : await parseJsonBody(request);

      const result = await service.remove(
        {
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
        },
        input,
      );

      return noStoreJson(
        {
          deleted: result.deleted,
          id: result.id,
        },
        { status: 200 },
      );
    } catch (error) {
      return handleRouteError(error);
    }
  }

  return { GET, POST, PATCH, DELETE };
}

const defaultHandlers = createTelemetryRouteHandlers();

export const { GET, POST, PATCH, DELETE } = defaultHandlers;
