import {
  buildSseProgressResponse,
  DomainError,
  type CoreStateRepository,
  type TenantCircuitBreaker,
  type TenantTokenBucketLimiter,
} from "../../../../../../core/shared/production_kernel";
import { createBehavioralProbingSupabaseRepository } from "../../../../../../core/behavioral/behavioral_follow_up_probing_adapter";
import type { BehavioralProbingPayload } from "../../../../../../core/behavioral/behavioral_follow_up_probing_schema";
import {
  BEHAVIORAL_PROBING_FEATURE_ID,
  BehavioralFollowUpProbingService,
} from "../../../../../../core/behavioral/behavioral_follow_up_probing_service";
import {
  authenticateServerRequest,
  noStoreJson,
  type AuthLookupPort,
} from "../../../../../lib/server-auth-guard";

export interface BehavioralProbingRouteDeps {
  repository?: CoreStateRepository<BehavioralProbingPayload>;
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
        message: "Unexpected error processing behavioral follow-up probing request.",
      },
    },
    { status: 500 },
  );
}

async function readJsonBody(request: Request): Promise<unknown> {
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

export function createBehavioralProbingRouteHandlers(
  deps: BehavioralProbingRouteDeps = {},
) {
  const service = new BehavioralFollowUpProbingService({
    repository: deps.repository ?? createBehavioralProbingSupabaseRepository(),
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
  }

  async function POST(request: Request): Promise<Response> {
    const auth = await authenticateServerRequest(request, {
      requiredPermission: "core:write",
      lookup: deps.authLookup,
    });
    if (!auth.ok) return auth.response;

    try {
      const body = await readJsonBody(request);
      const idempotencyKey =
        request.headers.get("idempotency-key") ??
        request.headers.get("Idempotency-Key") ??
        undefined;

      const result = await service.createPlan(
        auth.principal,
        body,
        idempotencyKey,
      );

      const url = new URL(request.url);
      const acceptHeader = request.headers.get("accept") ?? "";
      const wantsSse =
        url.searchParams.get("stream") === "sse" ||
        acceptHeader.indexOf("text/event-stream") !== -1;

      if (wantsSse) {
        return buildSseProgressResponse([
          {
            event: "probing.plan.started",
            data: {
              featureId: BEHAVIORAL_PROBING_FEATURE_ID,
              sessionId: result.row.payload_json.sessionId,
              competency: result.row.payload_json.competency,
            },
          },
          {
            event: "probing.plan.completed",
            data: {
              data: result.row,
              event: result.event,
              replayed: result.replayed,
            },
          },
        ]);
      }

      return noStoreJson(
        {
          data: result.row,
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

    try {
      const body = await readJsonBody(request);
      const result = await service.advancePlan(auth.principal, body);
      return noStoreJson(
        {
          data: result.row,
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

    try {
      const url = new URL(request.url);
      let id = url.searchParams.get("id");
      if (!id) {
        const body = await readJsonBody(request);
        if (
          body !== null &&
          typeof body === "object" &&
          "id" in body &&
          typeof (body as { id?: unknown }).id === "string"
        ) {
          id = (body as { id: string }).id;
        }
      }

      const result = await service.remove(auth.principal, id ?? "");
      return noStoreJson(result, { status: 200 });
    } catch (error) {
      return handleRouteError(error);
    }
  }

  return { GET, POST, PATCH, DELETE };
}

export const { GET, POST, PATCH, DELETE } = createBehavioralProbingRouteHandlers();
