import type { AuthLookupPort } from "@/lib/server-auth-guard";
import {
  authenticateServerRequest,
  noStoreJson,
} from "@/lib/server-auth-guard";
import {
  DomainError,
  type CoreStateRepository,
  type TenantCircuitBreaker,
  type TenantTokenBucketLimiter,
} from "../../../../../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../../../../../core/shared/supabase_state_repository";
import {
  CreateFeatureFlagEvaluationSchema,
  DeleteFeatureFlagQuerySchema,
  FEATURE_ID,
  GetFeatureFlagQuerySchema,
  STATE_TABLE_NAME,
  UpdateFeatureFlagAssignmentSchema,
  type FeatureFlagAssignmentPayload,
} from "../../../../../../flags/growthbook/r16_feature_flags_controlled_rollout_sdk_schema";
import { FeatureFlagControlledRolloutService } from "../../../../../../flags/growthbook/r16_feature_flags_controlled_rollout_sdk_service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface FeatureFlagRouteDependencies {
  repository?: CoreStateRepository<FeatureFlagAssignmentPayload>;
  authLookup?: AuthLookupPort;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export interface FeatureFlagRouteHandlers {
  GET: (request: Request) => Promise<Response>;
  POST: (request: Request) => Promise<Response>;
  PATCH: (request: Request) => Promise<Response>;
  DELETE: (request: Request) => Promise<Response>;
}

async function parseJsonBody(
  request: Request,
): Promise<{ ok: true; data: unknown } | { ok: false; response: Response }> {
  try {
    const data: unknown = await request.json();
    return { ok: true, data };
  } catch {
    return {
      ok: false,
      response: noStoreJson(
        {
          error: {
            code: "INVALID_JSON",
            message: "Request body must be valid JSON.",
          },
        },
        { status: 400 },
      ),
    };
  }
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
        message: "Unexpected error processing feature flag rollout request.",
      },
    },
    { status: 500 },
  );
}

export function createFeatureFlagRouteHandlers(
  deps: FeatureFlagRouteDependencies = {},
): FeatureFlagRouteHandlers {
  const repository =
    deps.repository ??
    createSupabaseStateRepository<FeatureFlagAssignmentPayload>(
      STATE_TABLE_NAME,
    );

  const service = new FeatureFlagControlledRolloutService({
    repository,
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

      const url = new URL(request.url);
      const parsed = GetFeatureFlagQuerySchema.safeParse({
        id: url.searchParams.get("id") ?? undefined,
        flagKey: url.searchParams.get("flagKey") ?? undefined,
        limit: url.searchParams.get("limit") ?? undefined,
      });

      if (!parsed.success) {
        return noStoreJson(
          {
            error: {
              code: "VALIDATION_ERROR",
              message: "Invalid query parameters.",
              issues: parsed.error.issues,
            },
          },
          { status: 400 },
        );
      }

      try {
        const result = await service.getAssignments(
          {
            tenantId: auth.principal.tenantId,
            actorId: auth.principal.actorId,
          },
          parsed.data,
        );
        return noStoreJson(
          {
            featureId: FEATURE_ID,
            ...result,
          },
          { status: 200 },
        );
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

      const body = await parseJsonBody(request);
      if (!body.ok) {
        return body.response;
      }

      const parsed = CreateFeatureFlagEvaluationSchema.safeParse(body.data);
      if (!parsed.success) {
        return noStoreJson(
          {
            error: {
              code: "VALIDATION_ERROR",
              message: "Invalid feature flag evaluation payload.",
              issues: parsed.error.issues,
            },
          },
          { status: 400 },
        );
      }

      const idempotencyKey =
        request.headers.get("idempotency-key") ??
        request.headers.get("Idempotency-Key");

      try {
        const result = await service.evaluateAndAssign(
          {
            tenantId: auth.principal.tenantId,
            actorId: auth.principal.actorId,
          },
          parsed.data,
          idempotencyKey,
        );
        return noStoreJson(
          {
            featureId: FEATURE_ID,
            ...result,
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

      const body = await parseJsonBody(request);
      if (!body.ok) {
        return body.response;
      }

      const parsed = UpdateFeatureFlagAssignmentSchema.safeParse(body.data);
      if (!parsed.success) {
        return noStoreJson(
          {
            error: {
              code: "VALIDATION_ERROR",
              message: "Invalid feature flag update payload.",
              issues: parsed.error.issues,
            },
          },
          { status: 400 },
        );
      }

      try {
        const result = await service.updateAssignment(
          {
            tenantId: auth.principal.tenantId,
            actorId: auth.principal.actorId,
          },
          parsed.data,
        );
        return noStoreJson(
          {
            featureId: FEATURE_ID,
            ...result,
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

      const url = new URL(request.url);
      let candidateId: unknown = url.searchParams.get("id") ?? undefined;

      if (candidateId === undefined) {
        const contentType = request.headers.get("content-type") ?? "";
        if (contentType.includes("application/json")) {
          const body = await parseJsonBody(request);
          if (!body.ok) {
            return body.response;
          }
          if (
            typeof body.data === "object" &&
            body.data !== null &&
            "id" in body.data
          ) {
            candidateId = (body.data as { id?: unknown }).id;
          }
        }
      }

      const parsed = DeleteFeatureFlagQuerySchema.safeParse({
        id: candidateId,
      });
      if (!parsed.success) {
        return noStoreJson(
          {
            error: {
              code: "VALIDATION_ERROR",
              message: "Valid assignment id is required for deletion.",
              issues: parsed.error.issues,
            },
          },
          { status: 400 },
        );
      }

      try {
        const result = await service.deleteAssignment(
          {
            tenantId: auth.principal.tenantId,
            actorId: auth.principal.actorId,
          },
          parsed.data.id,
        );
        return noStoreJson(
          {
            featureId: FEATURE_ID,
            ...result,
          },
          { status: 200 },
        );
      } catch (error) {
        return handleRouteError(error);
      }
    },
  };
}

const defaultHandlers = createFeatureFlagRouteHandlers();

export const GET = defaultHandlers.GET;
export const POST = defaultHandlers.POST;
export const PATCH = defaultHandlers.PATCH;
export const DELETE = defaultHandlers.DELETE;
