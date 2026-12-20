import {
  buildSseProgressResponse,
  DomainError,
  type CoreStateRepository,
  type TenantCircuitBreaker,
  type TenantTokenBucketLimiter,
} from "../../../../../../core/shared/production_kernel";
import type { McpInvocationPayload } from "../../../../../../api/mcp/typed_mcp_server_tool_schema_contract_schema";
import { TypedMcpServerService } from "../../../../../../api/mcp/typed_mcp_server_tool_schema_contract_service";
import {
  authenticateServerRequest,
  noStoreJson,
  type AuthLookupPort,
} from "../../../../../lib/server-auth-guard";

export interface McpRouteHandlerDeps {
  repository?: CoreStateRepository<McpInvocationPayload>;
  authLookup?: AuthLookupPort;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export interface McpRouteHandlers {
  GET(request: Request): Promise<Response>;
  POST(request: Request): Promise<Response>;
  PATCH(request: Request): Promise<Response>;
  DELETE(request: Request): Promise<Response>;
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return (await request.json()) as unknown;
  } catch {
    throw new DomainError(
      "INVALID_JSON",
      "Request body must be valid JSON.",
      400,
    );
  }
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
        message: "An unexpected error occurred while processing the MCP request.",
      },
    },
    { status: 500 },
  );
}

export function createMcpRouteHandlers(
  deps: McpRouteHandlerDeps = {},
): McpRouteHandlers {
  const service = new TypedMcpServerService({
    repository: deps.repository,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
  });

  async function GET(request: Request): Promise<Response> {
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
        const result = await service.getById(
          { tenantId: auth.principal.tenantId },
          id,
        );
        return noStoreJson({ data: result.data }, { status: 200 });
      }

      const rawLimit = url.searchParams.get("limit");
      const parsedLimit = rawLimit ? Number.parseInt(rawLimit, 10) : 50;
      const limit = Number.isFinite(parsedLimit) ? parsedLimit : 50;
      const result = await service.list(
        { tenantId: auth.principal.tenantId },
        limit,
      );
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
    if (!auth.ok) {
      return auth.response;
    }

    try {
      const body = await parseJsonBody(request);
      const idempotencyKey =
        request.headers.get("idempotency-key") ??
        request.headers.get("Idempotency-Key") ??
        undefined;

      const result = await service.invokeTool(
        {
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
          idempotencyKey,
        },
        body,
      );

      const url = new URL(request.url);
      const acceptHeader = request.headers.get("accept") ?? "";
      const wantsSse =
        acceptHeader.includes("text/event-stream") ||
        url.searchParams.get("stream") === "true";

      if (wantsSse) {
        return buildSseProgressResponse([
          {
            event: "policy.evaluated",
            data: {
              invocationId: result.data.id,
              toolName: result.data.payload_json.toolName,
              riskTier: result.data.payload_json.riskTier,
              approvalState: result.data.payload_json.approvalState,
              policyProxyOverheadMs:
                result.data.payload_json.policy.policyProxyOverheadMs,
              withinLatencyBudget:
                result.data.payload_json.policy.withinLatencyBudget,
            },
          },
          {
            event: "invocation.completed",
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
    if (!auth.ok) {
      return auth.response;
    }

    try {
      const body = await parseJsonBody(request);
      const result = await service.decideApproval(
        {
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
        },
        body,
      );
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
    if (!auth.ok) {
      return auth.response;
    }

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
        { deleted: result.deleted, id: result.id },
        { status: 200 },
      );
    } catch (error) {
      return handleRouteError(error);
    }
  }

  return { GET, POST, PATCH, DELETE };
}

export const { GET, POST, PATCH, DELETE } = createMcpRouteHandlers();
