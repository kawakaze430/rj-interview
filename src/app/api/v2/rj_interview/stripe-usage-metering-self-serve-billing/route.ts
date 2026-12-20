import {
  authenticateServerRequest,
  noStoreJson,
  type AuthenticateOptions,
  type AuthGuardResult,
} from "@/lib/server-auth-guard";
import { DomainError } from "../../../../../../core/shared/production_kernel";
import {
  BillingCreateRequestSchema,
  BillingDeleteQuerySchema,
  BillingQuerySchema,
  BillingUpdateRequestSchema,
} from "../../../../../../billing/metering/stripe_usage_metering_self_serve_billing_schema";
import {
  createStripeUsageMeteringSelfServeBillingService,
  type StripeUsageMeteringSelfServeBillingService,
} from "../../../../../../billing/metering/stripe_usage_metering_self_serve_billing_service";

export interface BillingRouteHandlerDeps {
  service?: StripeUsageMeteringSelfServeBillingService;
  authenticate?: (
    request: Request,
    options?: AuthenticateOptions,
  ) => Promise<AuthGuardResult>;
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
        message: "An unexpected error occurred while processing the billing request.",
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
            code: "INVALID_JSON",
            message: "Request body must be valid JSON.",
          },
        },
        { status: 400 },
      ),
    };
  }
}

export function createBillingEntitlementRouteHandlers(
  deps: BillingRouteHandlerDeps = {},
): {
  GET: (request: Request) => Promise<Response>;
  POST: (request: Request) => Promise<Response>;
  PATCH: (request: Request) => Promise<Response>;
  DELETE: (request: Request) => Promise<Response>;
} {
  const service =
    deps.service ?? createStripeUsageMeteringSelfServeBillingService();
  const authenticate = deps.authenticate ?? authenticateServerRequest;

  async function GET(request: Request): Promise<Response> {
    const auth = await authenticate(request, {
      requiredPermission: "core:read",
    });
    if (!auth.ok) {
      return auth.response;
    }

    const url = new URL(request.url);
    const parsedQuery = BillingQuerySchema.safeParse({
      id: url.searchParams.get("id") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
      evaluateFeature: url.searchParams.get("evaluateFeature") ?? undefined,
      simulateDegraded: url.searchParams.get("simulateDegraded") ?? undefined,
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

    try {
      const result = await service.listOrGet(
        {
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
        },
        parsedQuery.data,
      );
      return noStoreJson(result, { status: 200 });
    } catch (error) {
      return handleRouteError(error);
    }
  }

  async function POST(request: Request): Promise<Response> {
    const auth = await authenticate(request, {
      requiredPermission: "core:write",
    });
    if (!auth.ok) {
      return auth.response;
    }

    const bodyResult = await parseJsonBody(request);
    if (!bodyResult.ok) {
      return bodyResult.response;
    }

    const parsedBody = BillingCreateRequestSchema.safeParse(bodyResult.data);
    if (!parsedBody.success) {
      return noStoreJson(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid billing provisioning or metering payload.",
            issues: parsedBody.error.issues,
          },
        },
        { status: 400 },
      );
    }

    const idempotencyKey =
      request.headers.get("idempotency-key") ??
      request.headers.get("Idempotency-Key");

    try {
      const result = await service.create(
        {
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
        },
        parsedBody.data,
        idempotencyKey,
      );
      return noStoreJson(result, {
        status: result.idempotentReplay ? 200 : 201,
      });
    } catch (error) {
      return handleRouteError(error);
    }
  }

  async function PATCH(request: Request): Promise<Response> {
    const auth = await authenticate(request, {
      requiredPermission: "core:write",
    });
    if (!auth.ok) {
      return auth.response;
    }

    const bodyResult = await parseJsonBody(request);
    if (!bodyResult.ok) {
      return bodyResult.response;
    }

    const parsedBody = BillingUpdateRequestSchema.safeParse(bodyResult.data);
    if (!parsedBody.success) {
      return noStoreJson(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid billing update payload.",
            issues: parsedBody.error.issues,
          },
        },
        { status: 400 },
      );
    }

    try {
      const result = await service.update(
        {
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
        },
        parsedBody.data,
      );
      return noStoreJson(result, { status: 200 });
    } catch (error) {
      return handleRouteError(error);
    }
  }

  async function DELETE(request: Request): Promise<Response> {
    const auth = await authenticate(request, {
      requiredPermission: "core:delete",
    });
    if (!auth.ok) {
      return auth.response;
    }

    const url = new URL(request.url);
    const parsedQuery = BillingDeleteQuerySchema.safeParse({
      id: url.searchParams.get("id") ?? "",
    });

    if (!parsedQuery.success) {
      return noStoreJson(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Valid 'id' query parameter is required.",
            issues: parsedQuery.error.issues,
          },
        },
        { status: 400 },
      );
    }

    try {
      const result = await service.remove(
        {
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
        },
        parsedQuery.data.id,
      );
      return noStoreJson(result, { status: 200 });
    } catch (error) {
      return handleRouteError(error);
    }
  }

  return { GET, POST, PATCH, DELETE };
}

const defaultHandlers = createBillingEntitlementRouteHandlers();

export const GET = defaultHandlers.GET;
export const POST = defaultHandlers.POST;
export const PATCH = defaultHandlers.PATCH;
export const DELETE = defaultHandlers.DELETE;
