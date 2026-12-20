import { ZodError } from "zod";
import {
  authenticateServerRequest,
  noStoreJson,
  type AuthenticateOptions,
  type AuthGuardResult,
} from "@/lib/server-auth-guard";
import {
  buildSseProgressResponse,
  DomainError,
  type CoreStateRepository,
  type TenantCircuitBreaker,
  type TenantTokenBucketLimiter,
} from "../../../../../../core/shared/production_kernel";
import { createLiveRubricSupabaseRepository } from "../../../../../../core/live/live_rubric_star_scoring_adapter";
import {
  CreateRubricEvaluationSchema,
  DeleteRubricEvaluationSchema,
  UpdateRubricEvaluationSchema,
  type RubricEvaluationPayload,
} from "../../../../../../core/live/live_rubric_star_scoring_schema";
import { LiveRubricStarScoringService } from "../../../../../../core/live/live_rubric_star_scoring_service";

export interface LiveRubricRouteDeps {
  repository?: CoreStateRepository<RubricEvaluationPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
  service?: LiveRubricStarScoringService;
  eventSource?: string;
  authenticate?: (
    request: Request,
    options?: AuthenticateOptions,
  ) => Promise<AuthGuardResult>;
}

export interface LiveRubricRouteHandlers {
  GET: (request: Request) => Promise<Response>;
  POST: (request: Request) => Promise<Response>;
  PATCH: (request: Request) => Promise<Response>;
  DELETE: (request: Request) => Promise<Response>;
}

async function parseJsonBody(
  request: Request,
): Promise<{ ok: true; body: unknown } | { ok: false; response: Response }> {
  try {
    const body: unknown = await request.json();
    return { ok: true, body };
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

  if (error instanceof ZodError) {
    return noStoreJson(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Request validation failed.",
          issues: error.issues,
        },
      },
      { status: 400 },
    );
  }

  return noStoreJson(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected internal error occurred.",
      },
    },
    { status: 500 },
  );
}

function wantsSseStream(request: Request): boolean {
  const url = new URL(request.url);
  if (url.searchParams.get("stream") === "sse") {
    return true;
  }
  const accept = request.headers.get("accept") ?? "";
  return accept.toLowerCase().includes("text/event-stream");
}

export function createLiveRubricRouteHandlers(
  deps: LiveRubricRouteDeps = {},
): LiveRubricRouteHandlers {
  const authenticate = deps.authenticate ?? authenticateServerRequest;
  const service =
    deps.service ??
    new LiveRubricStarScoringService({
      repository: deps.repository ?? createLiveRubricSupabaseRepository(),
      circuitBreaker: deps.circuitBreaker,
      rateLimiter: deps.rateLimiter,
      eventSource: deps.eventSource,
    });

  async function GET(request: Request): Promise<Response> {
    const auth = await authenticate(request, {
      requiredPermission: "core:read",
    });
    if (!auth.ok) {
      return auth.response;
    }

    try {
      const url = new URL(request.url);
      const idParam = url.searchParams.get("id");
      if (idParam !== null) {
        const parsedId = DeleteRubricEvaluationSchema.safeParse({
          id: idParam,
        });
        if (!parsedId.success) {
          return noStoreJson(
            {
              error: {
                code: "VALIDATION_ERROR",
                message: "Query parameter 'id' must be a valid UUID.",
                issues: parsedId.error.issues,
              },
            },
            { status: 400 },
          );
        }
        const row = await service.getById(auth.principal, parsedId.data.id);
        return noStoreJson({ data: row }, { status: 200 });
      }

      const limitParam = url.searchParams.get("limit");
      let limit = 50;
      if (limitParam !== null) {
        const parsedLimit = Number(limitParam);
        if (
          !Number.isInteger(parsedLimit) ||
          parsedLimit < 1 ||
          parsedLimit > 100
        ) {
          return noStoreJson(
            {
              error: {
                code: "VALIDATION_ERROR",
                message: "Query parameter 'limit' must be an integer between 1 and 100.",
              },
            },
            { status: 400 },
          );
        }
        limit = parsedLimit;
      }

      const rows = await service.list(auth.principal, limit);
      return noStoreJson(
        { data: rows, count: rows.length },
        { status: 200 },
      );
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

    const parsed = CreateRubricEvaluationSchema.safeParse(bodyResult.body);
    if (!parsed.success) {
      return noStoreJson(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid rubric evaluation payload.",
            issues: parsed.error.issues,
          },
        },
        { status: 400 },
      );
    }

    const headerIdempotencyKey =
      request.headers.get("idempotency-key") ??
      request.headers.get("x-idempotency-key") ??
      undefined;

    try {
      const result = await service.execute(
        auth.principal,
        parsed.data,
        headerIdempotencyKey ?? parsed.data.idempotencyKey,
      );

      if (wantsSseStream(request)) {
        return buildSseProgressResponse([
          {
            event: "progress",
            data: {
              stage: "validated",
              progress: 25,
              sessionId: parsed.data.sessionId,
            },
          },
          {
            event: "progress",
            data: {
              stage: result.degradedMode ? "fallback_scored" : "scored",
              progress: 75,
              overallScore: result.row.payload_json.overallScore,
              degradedMode: result.degradedMode,
              replayed: result.replayed,
            },
          },
          {
            event: "completed",
            data: {
              evaluation: result.row,
              replayed: result.replayed,
              degradedMode: result.degradedMode,
              cloudEvent: result.cloudEvent,
            },
          },
        ]);
      }

      return noStoreJson(
        {
          data: result.row,
          replayed: result.replayed,
          degradedMode: result.degradedMode,
          cloudEvent: result.cloudEvent,
        },
        { status: result.replayed ? 200 : 201 },
      );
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

    const parsed = UpdateRubricEvaluationSchema.safeParse(bodyResult.body);
    if (!parsed.success) {
      return noStoreJson(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid rubric evaluation update payload.",
            issues: parsed.error.issues,
          },
        },
        { status: 400 },
      );
    }

    try {
      const updated = await service.update(auth.principal, parsed.data);
      return noStoreJson({ data: updated }, { status: 200 });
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
    const queryId = url.searchParams.get("id");
    let rawDeleteInput: unknown;

    if (queryId !== null) {
      rawDeleteInput = { id: queryId };
    } else {
      const bodyResult = await parseJsonBody(request);
      if (!bodyResult.ok) {
        return bodyResult.response;
      }
      rawDeleteInput = bodyResult.body;
    }

    const parsed = DeleteRubricEvaluationSchema.safeParse(rawDeleteInput);
    if (!parsed.success) {
      return noStoreJson(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid rubric evaluation delete request.",
            issues: parsed.error.issues,
          },
        },
        { status: 400 },
      );
    }

    try {
      const removed = await service.remove(auth.principal, parsed.data.id);
      return noStoreJson({ data: removed }, { status: 200 });
    } catch (error) {
      return handleRouteError(error);
    }
  }

  return { GET, POST, PATCH, DELETE };
}

const defaultHandlers = createLiveRubricRouteHandlers();

export const GET = defaultHandlers.GET;
export const POST = defaultHandlers.POST;
export const PATCH = defaultHandlers.PATCH;
export const DELETE = defaultHandlers.DELETE;
