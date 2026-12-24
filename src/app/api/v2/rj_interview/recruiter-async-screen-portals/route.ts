import crypto from "node:crypto";
import type {
  CoreStateRepository,
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../../../../../core/shared/production_kernel";
import {
  DomainError,
  buildSseProgressResponse,
} from "../../../../../../core/shared/production_kernel";
import { createAsyncPortalSupabaseRepository } from "../../../../../../core/recruiter/recruiter_async_screen_portals_adapter";
import type { AsyncPortalPayload } from "../../../../../../core/recruiter/recruiter_async_screen_portals_schema";
import { RecruiterAsyncScreenPortalsService } from "../../../../../../core/recruiter/recruiter_async_screen_portals_service";
import type { AuthLookupPort } from "../../../../../lib/server-auth-guard";
import {
  authenticateServerRequest,
  noStoreJson,
} from "../../../../../lib/server-auth-guard";

export interface AsyncPortalRouteHandlerDeps {
  repository?: CoreStateRepository<AsyncPortalPayload>;
  authLookup?: AuthLookupPort;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export interface AsyncPortalRouteHandlers {
  GET(request: Request): Promise<Response>;
  POST(request: Request): Promise<Response>;
  PATCH(request: Request): Promise<Response>;
  DELETE(request: Request): Promise<Response>;
}

function handleRouteError(error: unknown): Response {
  if (error instanceof DomainError) {
    const headers: Record<string, string> = {};
    if (
      error.status === 429 &&
      error.details &&
      typeof error.details.retryAfterSeconds === "number"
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
        message: "An unexpected error occurred while processing the request.",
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

function extractIdempotencyKey(request: Request, body: unknown): string {
  const headerKey =
    request.headers.get("idempotency-key") ??
    request.headers.get("x-idempotency-key");
  if (headerKey && headerKey.trim().length > 0) {
    return headerKey.trim();
  }

  if (body && typeof body === "object" && !Array.isArray(body)) {
    const record = body as Record<string, unknown>;
    if (
      typeof record.idempotencyKey === "string" &&
      record.idempotencyKey.trim().length > 0
    ) {
      return record.idempotencyKey.trim();
    }
  }

  return crypto.randomUUID();
}

function wantsSseStream(request: Request): boolean {
  const url = new URL(request.url);
  if (url.searchParams.get("stream") === "sse") {
    return true;
  }
  const accept = request.headers.get("accept") ?? "";
  return accept.toLowerCase().includes("text/event-stream");
}

export function createAsyncPortalRouteHandlers(
  deps: AsyncPortalRouteHandlerDeps = {},
): AsyncPortalRouteHandlers {
  const service = new RecruiterAsyncScreenPortalsService({
    repository: deps.repository ?? createAsyncPortalSupabaseRepository(),
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
  });

  return {
    async GET(request: Request): Promise<Response> {
      const auth = await authenticateServerRequest(request, {
        requiredPermission: "core:read",
        lookup: deps.authLookup,
      });
      if (!auth.ok) {
        return auth.response;
      }

      try {
        const url = new URL(request.url);
        const id = url.searchParams.get("id");
        if (id) {
          const data = await service.getById(auth.principal, id);
          return noStoreJson({ data }, { status: 200 });
        }

        const rawLimit = url.searchParams.get("limit");
        const parsedLimit = rawLimit !== null ? Number(rawLimit) : undefined;
        const data = await service.list(auth.principal, parsedLimit);
        return noStoreJson({ data, count: data.length }, { status: 200 });
      } catch (error) {
        return handleRouteError(error);
      }
    },

    async POST(request: Request): Promise<Response> {
      const auth = await authenticateServerRequest(request, {
        requiredPermission: "core:write",
        lookup: deps.authLookup,
      });
      if (!auth.ok) {
        return auth.response;
      }

      try {
        const body = await parseJsonBody(request);
        const idempotencyKey = extractIdempotencyKey(request, body);
        const result = await service.createPortal(
          auth.principal,
          body,
          idempotencyKey,
        );

        if (wantsSseStream(request)) {
          return buildSseProgressResponse([
            {
              event: "portal.validated",
              data: {
                id: result.data.id,
                status: result.data.status,
                replayed: result.replayed,
              },
            },
            {
              event: "portal.ready",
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
    },

    async PATCH(request: Request): Promise<Response> {
      const auth = await authenticateServerRequest(request, {
        requiredPermission: "core:write",
        lookup: deps.authLookup,
      });
      if (!auth.ok) {
        return auth.response;
      }

      try {
        const body = await parseJsonBody(request);
        const result = await service.updatePortal(auth.principal, body);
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
    },

    async DELETE(request: Request): Promise<Response> {
      const auth = await authenticateServerRequest(request, {
        requiredPermission: "core:delete",
        lookup: deps.authLookup,
      });
      if (!auth.ok) {
        return auth.response;
      }

      try {
        const url = new URL(request.url);
        let id = url.searchParams.get("id") ?? "";

        if (!id) {
          const body = await parseJsonBody(request);
          if (body && typeof body === "object" && !Array.isArray(body)) {
            const record = body as Record<string, unknown>;
            if (typeof record.id === "string") {
              id = record.id;
            }
          }
        }

        const result = await service.remove(auth.principal, id);
        return noStoreJson(result, { status: 200 });
      } catch (error) {
        return handleRouteError(error);
      }
    },
  };
}

const defaultHandlers = createAsyncPortalRouteHandlers({
  repository: createAsyncPortalSupabaseRepository(),
});

export const GET = defaultHandlers.GET;
export const POST = defaultHandlers.POST;
export const PATCH = defaultHandlers.PATCH;
export const DELETE = defaultHandlers.DELETE;
