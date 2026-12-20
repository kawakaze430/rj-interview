import {
  buildSseProgressResponse,
  computeSha256Hex,
  DomainError,
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
  type CoreStateRepository,
} from "../../../../../../core/shared/production_kernel";
import type { WorkflowBridgeOutboxPayload } from "../../../../../../integrations/n8n/r03_cloudevents_durable_workflow_bridge_schema";
import { R03CloudEventsBridgeService } from "../../../../../../integrations/n8n/r03_cloudevents_durable_workflow_bridge_service";
import {
  authenticateServerRequest,
  noStoreJson,
  type AuthLookupPort,
} from "../../../../../lib/server-auth-guard";

export interface WorkflowBridgeRouteDeps {
  repository?: CoreStateRepository<WorkflowBridgeOutboxPayload>;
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
        message: "An unexpected error occurred in the workflow bridge.",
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

export function createWorkflowBridgeRouteHandlers(
  deps: WorkflowBridgeRouteDeps = {},
) {
  const circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
  const rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  const service = new R03CloudEventsBridgeService({
    repository: deps.repository,
    circuitBreaker,
  });

  function enforceRateLimit(tenantId: string): Response | null {
    const verdict = rateLimiter.consume(tenantId, 1);
    if (!verdict.allowed) {
      return noStoreJson(
        {
          error: {
            code: "RATE_LIMITED",
            message: "Tenant rate limit exceeded for workflow bridge.",
            retryAfterSeconds: verdict.retryAfterSeconds,
          },
        },
        {
          status: 429,
          headers: {
            "Retry-After": String(verdict.retryAfterSeconds),
          },
        },
      );
    }
    return null;
  }

  async function GET(request: Request): Promise<Response> {
    const auth = await authenticateServerRequest(request, {
      requiredPermission: "core:read",
      lookup: deps.authLookup,
    });
    if (!auth.ok) return auth.response;

    const limited = enforceRateLimit(auth.principal.tenantId);
    if (limited) return limited;

    try {
      const url = new URL(request.url);
      const id = url.searchParams.get("id");
      if (id) {
        const data = await service.getById({
          tenantId: auth.principal.tenantId,
          id,
        });
        return noStoreJson({ data }, { status: 200 });
      }

      const rawLimit = url.searchParams.get("limit");
      const limit = rawLimit ? Number(rawLimit) : undefined;
      const result = await service.list({
        tenantId: auth.principal.tenantId,
        limit,
      });
      return noStoreJson(
        { data: result.data, count: result.count },
        { status: 200 },
      );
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

    const limited = enforceRateLimit(auth.principal.tenantId);
    if (limited) return limited;

    try {
      const body = await parseJsonBody(request);
      const headerIdempotencyKey =
        request.headers.get("idempotency-key")?.trim() ??
        request.headers.get("Idempotency-Key")?.trim();
      const idempotencyKey =
        headerIdempotencyKey && headerIdempotencyKey.length > 0
          ? headerIdempotencyKey
          : `f13-${computeSha256Hex({ tenantId: auth.principal.tenantId, body })}`;

      const result = await service.enqueueEvent({
        tenantId: auth.principal.tenantId,
        actorId: auth.principal.actorId,
        idempotencyKey,
        input: body as Parameters<R03CloudEventsBridgeService["enqueueEvent"]>[0]["input"],
      });

      const url = new URL(request.url);
      const wantsSse =
        url.searchParams.get("stream") === "true" ||
        (request.headers.get("accept") ?? "").includes("text/event-stream");

      if (wantsSse) {
        return buildSseProgressResponse([
          {
            event: "outbox.enqueued",
            data: {
              id: result.data.id,
              status: result.data.status,
              outboxState: result.data.payload_json.outboxState,
              enqueueLatencyMs: result.data.payload_json.enqueueLatencyMs,
              replayed: result.replayed,
            },
          },
          {
            event: "cloudevent.emitted",
            data: result.event,
          },
          {
            event: "complete",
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

    const limited = enforceRateLimit(auth.principal.tenantId);
    if (limited) return limited;

    try {
      const body = await parseJsonBody(request);
      const result = await service.advanceOutbox({
        tenantId: auth.principal.tenantId,
        actorId: auth.principal.actorId,
        input: body as Parameters<R03CloudEventsBridgeService["advanceOutbox"]>[0]["input"],
      });

      return noStoreJson(
        { data: result.data, event: result.event },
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

    const limited = enforceRateLimit(auth.principal.tenantId);
    if (limited) return limited;

    try {
      const url = new URL(request.url);
      const queryId = url.searchParams.get("id");
      let input: { id: string };

      if (queryId) {
        input = { id: queryId };
      } else {
        const body = await parseJsonBody(request);
        input = body as { id: string };
      }

      const result = await service.remove({
        tenantId: auth.principal.tenantId,
        actorId: auth.principal.actorId,
        input,
      });

      return noStoreJson(
        { deleted: result.deleted, id: result.id },
        { status: 200 },
      );
    } catch (error) {
      return handleRouteError(error);
    }
  }

  return { GET, POST, PATCH, DELETE };
}

const defaultHandlers = createWorkflowBridgeRouteHandlers();

export const GET = defaultHandlers.GET;
export const POST = defaultHandlers.POST;
export const PATCH = defaultHandlers.PATCH;
export const DELETE = defaultHandlers.DELETE;
