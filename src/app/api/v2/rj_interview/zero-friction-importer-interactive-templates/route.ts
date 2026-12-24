import {
  authenticateServerRequest,
  noStoreJson,
  type AuthenticateOptions,
  type AuthGuardResult,
} from "@/lib/server-auth-guard";
import {
  DomainError,
  type CoreStateRepository,
  type TenantCircuitBreaker,
  type TenantTokenBucketLimiter,
} from "../../../../../../core/shared/production_kernel";
import {
  CreateOnboardingTemplateInputSchema,
  DeleteOnboardingTemplateQuerySchema,
  FEATURE_ID,
  GetOnboardingTemplateQuerySchema,
  PatchOnboardingTemplateInputSchema,
  type OnboardingTemplatePayload,
} from "../../../../../../ux/onboarding/zero_friction_importer_interactive_templates_schema";
import {
  createOnboardingTemplateService,
  type ZeroFrictionImporterInteractiveTemplatesService,
} from "../../../../../../ux/onboarding/zero_friction_importer_interactive_templates_service";

export interface OnboardingTemplateRouteDeps {
  service?: ZeroFrictionImporterInteractiveTemplatesService;
  repository?: CoreStateRepository<OnboardingTemplatePayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
  authenticate?: (
    request: Request,
    options?: AuthenticateOptions,
  ) => Promise<AuthGuardResult>;
}

export interface OnboardingTemplateRouteHandlers {
  GET: (request: Request) => Promise<Response>;
  POST: (request: Request) => Promise<Response>;
  PATCH: (request: Request) => Promise<Response>;
  DELETE: (request: Request) => Promise<Response>;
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
          details: error.details,
        },
      },
      { status: error.status, headers },
    );
  }

  return noStoreJson(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected server error occurred.",
      },
    },
    { status: 500 },
  );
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
            code: "INVALID_JSON_BODY",
            message: "Request body must be valid JSON.",
          },
        },
        { status: 400 },
      ),
    };
  }
}

export function createOnboardingTemplateRouteHandlers(
  deps: OnboardingTemplateRouteDeps = {},
): OnboardingTemplateRouteHandlers {
  const service =
    deps.service ??
    createOnboardingTemplateService({
      repository: deps.repository,
      circuitBreaker: deps.circuitBreaker,
      rateLimiter: deps.rateLimiter,
    });
  const authenticate = deps.authenticate ?? authenticateServerRequest;

  async function GET(request: Request): Promise<Response> {
    const auth = await authenticate(request, {
      requiredPermission: "core:read",
    });
    if (!auth.ok) return auth.response;

    try {
      const url = new URL(request.url);
      const parsedQuery = GetOnboardingTemplateQuerySchema.safeParse({
        id: url.searchParams.get("id") ?? undefined,
        limit: url.searchParams.get("limit") ?? undefined,
      });

      if (!parsedQuery.success) {
        return noStoreJson(
          {
            error: {
              code: "VALIDATION_ERROR",
              message: "Invalid query parameters.",
              issues: parsedQuery.error.issues,
            },
          },
          { status: 400 },
        );
      }

      const result = await service.listOrGet(
        {
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
        },
        parsedQuery.data,
      );

      return noStoreJson(
        {
          featureId: FEATURE_ID,
          items: result.items,
          totalConsumedUnits: result.totalConsumedUnits,
        },
        {
          status: 200,
          headers: {
            "X-RateLimit-Remaining": String(result.rateLimitRemaining),
          },
        },
      );
    } catch (error: unknown) {
      return handleRouteError(error);
    }
  }

  async function POST(request: Request): Promise<Response> {
    const auth = await authenticate(request, {
      requiredPermission: "core:write",
    });
    if (!auth.ok) return auth.response;

    const bodyResult = await parseJsonBody(request);
    if (!bodyResult.ok) return bodyResult.response;

    const parsedBody = CreateOnboardingTemplateInputSchema.safeParse(
      bodyResult.data,
    );
    if (!parsedBody.success) {
      return noStoreJson(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid request payload.",
            issues: parsedBody.error.issues,
          },
        },
        { status: 400 },
      );
    }

    try {
      const idempotencyKey =
        request.headers.get("idempotency-key") ??
        request.headers.get("Idempotency-Key");

      const result = await service.createImportTemplate(
        {
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
        },
        parsedBody.data,
        idempotencyKey,
      );

      return noStoreJson(
        {
          featureId: FEATURE_ID,
          replayed: result.replayed,
          record: result.record,
          event: result.event,
        },
        {
          status: result.replayed ? 200 : 201,
          headers: {
            "X-RateLimit-Remaining": String(result.rateLimitRemaining),
            "X-Idempotency-Replayed": result.replayed ? "true" : "false",
          },
        },
      );
    } catch (error: unknown) {
      return handleRouteError(error);
    }
  }

  async function PATCH(request: Request): Promise<Response> {
    const auth = await authenticate(request, {
      requiredPermission: "core:write",
    });
    if (!auth.ok) return auth.response;

    const bodyResult = await parseJsonBody(request);
    if (!bodyResult.ok) return bodyResult.response;

    const parsedBody = PatchOnboardingTemplateInputSchema.safeParse(
      bodyResult.data,
    );
    if (!parsedBody.success) {
      return noStoreJson(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid update payload.",
            issues: parsedBody.error.issues,
          },
        },
        { status: 400 },
      );
    }

    try {
      const result = await service.updateImportTemplate(
        {
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
        },
        parsedBody.data,
      );

      return noStoreJson(
        {
          featureId: FEATURE_ID,
          replayed: result.replayed,
          record: result.record,
          event: result.event,
        },
        {
          status: 200,
          headers: {
            "X-RateLimit-Remaining": String(result.rateLimitRemaining),
          },
        },
      );
    } catch (error: unknown) {
      return handleRouteError(error);
    }
  }

  async function DELETE(request: Request): Promise<Response> {
    const auth = await authenticate(request, {
      requiredPermission: "core:delete",
    });
    if (!auth.ok) return auth.response;

    try {
      const url = new URL(request.url);
      let candidateId = url.searchParams.get("id") ?? undefined;

      if (!candidateId) {
        const contentType = request.headers.get("content-type") ?? "";
        if (contentType.includes("application/json")) {
          const bodyResult = await parseJsonBody(request);
          if (!bodyResult.ok) return bodyResult.response;
          if (
            typeof bodyResult.data === "object" &&
            bodyResult.data !== null &&
            typeof (bodyResult.data as { id?: unknown }).id === "string"
          ) {
            candidateId = (bodyResult.data as { id: string }).id;
          }
        }
      }

      const parsedQuery = DeleteOnboardingTemplateQuerySchema.safeParse({
        id: candidateId,
      });
      if (!parsedQuery.success) {
        return noStoreJson(
          {
            error: {
              code: "VALIDATION_ERROR",
              message: "Valid 'id' query parameter or JSON body field is required.",
              issues: parsedQuery.error.issues,
            },
          },
          { status: 400 },
        );
      }

      const result = await service.deleteImportTemplate(
        {
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
        },
        parsedQuery.data.id,
      );

      return noStoreJson(
        {
          featureId: FEATURE_ID,
          deleted: result.deleted,
          id: result.id,
          event: result.event,
        },
        {
          status: 200,
          headers: {
            "X-RateLimit-Remaining": String(result.rateLimitRemaining),
          },
        },
      );
    } catch (error: unknown) {
      return handleRouteError(error);
    }
  }

  return { GET, POST, PATCH, DELETE };
}

const defaultHandlers = createOnboardingTemplateRouteHandlers();

export const GET = defaultHandlers.GET;
export const POST = defaultHandlers.POST;
export const PATCH = defaultHandlers.PATCH;
export const DELETE = defaultHandlers.DELETE;
