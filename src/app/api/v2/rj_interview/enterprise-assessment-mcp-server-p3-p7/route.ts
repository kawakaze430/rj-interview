import {
  authenticateServerRequest,
  noStoreJson,
  type AuthLookupPort,
} from "@/lib/server-auth-guard";
import {
  DomainError,
  type CoreExecutionStatus,
  type CoreStateRepository,
  type TenantCircuitBreaker,
  type TenantTokenBucketLimiter,
} from "../../../../../../core/shared/production_kernel";
import type { EnterpriseMcpServerPayload } from "../../../../../../mcp/enterprise-assessment/enterprise_assessment_mcp_server_p3_p7_schema";
import { EnterpriseAssessmentMcpServerService } from "../../../../../../mcp/enterprise-assessment/enterprise_assessment_mcp_server_p3_p7_service";

export interface EnterpriseMcpServerRouteDeps {
  repository?: CoreStateRepository<EnterpriseMcpServerPayload>;
  authLookup?: AuthLookupPort;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

const VALID_STATUSES: ReadonlySet<CoreExecutionStatus> = new Set<CoreExecutionStatus>([
  "PENDING",
  "RUNNING",
  "COMPLETED",
  "DEGRADED",
  "FAILED",
]);

function handleError(error: unknown): Response {
  if (error instanceof DomainError) {
    return noStoreJson(
      { error: { code: error.code, message: error.message, details: error.details } },
      { status: error.status },
    );
  }
  return noStoreJson(
    { error: { code: "INTERNAL_ERROR", message: "Unexpected error." } },
    { status: 500 },
  );
}

export function createEnterpriseMcpServerRouteHandlers(
  deps: EnterpriseMcpServerRouteDeps = {},
) {
  const service = new EnterpriseAssessmentMcpServerService({
    repository: deps.repository,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
  });

  async function GET(req: Request): Promise<Response> {
    const auth = await authenticateServerRequest(req, {
      requiredPermission: "core:read",
      lookup: deps.authLookup,
    });
    if (!auth.ok) return auth.response;
    try {
      const url = new URL(req.url);
      const id = url.searchParams.get("id");
      if (id) {
        const data = await service.getById(auth.principal.tenantId, id);
        return noStoreJson({ data }, { status: 200 });
      }
      const limit = Number(url.searchParams.get("limit") ?? "50");
      const rawStatus = url.searchParams.get("status")?.trim().toUpperCase();
      let status: CoreExecutionStatus | undefined;
      if (rawStatus) {
        if (!VALID_STATUSES.has(rawStatus as CoreExecutionStatus)) {
          throw new DomainError(
            "VALIDATION_ERROR",
            `Invalid status filter '${rawStatus}'.`,
            400,
          );
        }
        status = rawStatus as CoreExecutionStatus;
      }
      const search = url.searchParams.get("q")?.trim() || undefined;
      const data = await service.list(
        auth.principal.tenantId,
        Number.isFinite(limit) ? limit : 50,
        status !== undefined || search !== undefined ? { status, search } : undefined,
      );
      return noStoreJson({ data, count: data.length }, { status: 200 });
    } catch (error) {
      return handleError(error);
    }
  }

  async function POST(req: Request): Promise<Response> {
    const auth = await authenticateServerRequest(req, {
      requiredPermission: "core:write",
      lookup: deps.authLookup,
    });
    if (!auth.ok) return auth.response;
    try {
      const body = await req.json().catch(() => null);
      const idempotencyKey = req.headers.get("idempotency-key") ?? undefined;
      const result = await service.invoke(
        { tenantId: auth.principal.tenantId, actorId: auth.principal.actorId, idempotencyKey },
        body,
      );
      return noStoreJson(result, { status: result.replayed ? 200 : 201 });
    } catch (error) {
      return handleError(error);
    }
  }

  async function PATCH(req: Request): Promise<Response> {
    const auth = await authenticateServerRequest(req, {
      requiredPermission: "core:write",
      lookup: deps.authLookup,
    });
    if (!auth.ok) return auth.response;
    try {
      const body = await req.json().catch(() => null);
      const result = await service.update(
        { tenantId: auth.principal.tenantId, actorId: auth.principal.actorId },
        body,
      );
      return noStoreJson(result, { status: 200 });
    } catch (error) {
      return handleError(error);
    }
  }

  async function DELETE(req: Request): Promise<Response> {
    const auth = await authenticateServerRequest(req, {
      requiredPermission: "core:delete",
      lookup: deps.authLookup,
    });
    if (!auth.ok) return auth.response;
    try {
      const url = new URL(req.url);
      const queryId = url.searchParams.get("id");
      const body = (await req.json().catch(() => null)) as { id?: string } | null;
      const id = queryId ?? body?.id ?? "";
      const result = await service.remove(auth.principal.tenantId, id);
      return noStoreJson(result, { status: 200 });
    } catch (error) {
      return handleError(error);
    }
  }

  return { GET, POST, PATCH, DELETE };
}

const defaultHandlers = createEnterpriseMcpServerRouteHandlers();
export const GET = defaultHandlers.GET;
export const POST = defaultHandlers.POST;
export const PATCH = defaultHandlers.PATCH;
export const DELETE = defaultHandlers.DELETE;
