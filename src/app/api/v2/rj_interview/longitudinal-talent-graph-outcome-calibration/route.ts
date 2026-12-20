import {
  authenticateServerRequest,
  noStoreJson,
  type AuthLookupPort,
} from "@/lib/server-auth-guard";
import {
  DomainError,
  type CoreStateRepository,
  type TenantCircuitBreaker,
  type TenantTokenBucketLimiter,
} from "../../../../../../core/shared/production_kernel";
import type { LongitudinalCalibrationPayload } from "../../../../../../scoring/longitudinal-calibration/longitudinal_talent_graph_outcome_calibration_schema";
import { LongitudinalTalentGraphOutcomeCalibrationService } from "../../../../../../scoring/longitudinal-calibration/longitudinal_talent_graph_outcome_calibration_service";

export interface LongitudinalCalibrationRouteDeps {
  repository?: CoreStateRepository<LongitudinalCalibrationPayload>;
  authLookup?: AuthLookupPort;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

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

export function createLongitudinalCalibrationRouteHandlers(
  deps: LongitudinalCalibrationRouteDeps = {},
) {
  const service = new LongitudinalTalentGraphOutcomeCalibrationService({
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
      const status = url.searchParams.get("status") ?? undefined;
      const q = url.searchParams.get("q") ?? undefined;
      const data = await service.list(auth.principal.tenantId, {
        limit: Number.isFinite(limit) ? limit : 50,
        status,
        q,
      });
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
      const result = await service.calibrate(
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

const defaultHandlers = createLongitudinalCalibrationRouteHandlers();
export const GET = defaultHandlers.GET;
export const POST = defaultHandlers.POST;
export const PATCH = defaultHandlers.PATCH;
export const DELETE = defaultHandlers.DELETE;
