import { ZodError } from "zod";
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
import { createLiveRubricSupabaseRepository } from "../../../../../../core/live/live_rubric_star_scoring_adapter";
import {
  CreateRubricEvaluationSchema,
  DeleteRubricEvaluationSchema,
  UpdateRubricEvaluationSchema,
  type RubricEvaluationPayload,
} from "../../../../../../core/live/live_rubric_star_scoring_schema";
import { LiveRubricStarScoringService } from "../../../../../../core/live/live_rubric_star_scoring_service";

import { validateRubricSchemaVersion } from "../../../../../../core/live/live_rubric_star_scoring_contract";
import { streamRubricScoring } from "../../../../../../core/live/live_rubric_star_scoring_stream";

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
  let body: unknown;
  try {
    body = await request.json();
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

  try {
    validateRubricSchemaVersion(body);
    return { ok: true, body };
  } catch (error) {
    return { ok: false, response: handleRouteError(error) };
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
      explicitWorkspace: true,
      workspaceId: new URL(request.url).searchParams.get("workspace") ?? undefined,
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

      const rows = await service.list(auth.principal, limit, studioListFilters(url));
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
      explicitWorkspace: true,
      workspaceId: new URL(request.url).searchParams.get("workspace") ?? undefined,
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

    const idempotencyKey = headerIdempotencyKey ?? parsed.data.idempotencyKey;
    const input = parsed.data;
    const principal = auth.principal;

    if (wantsSseStream(request)) {
      return streamRubricScoring(input.sessionId, (onScored) =>
        service.execute(principal, input, idempotencyKey, onScored),
      );
    }

    try {
      const result = await service.execute(principal, input, idempotencyKey);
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
      explicitWorkspace: true,
      workspaceId: new URL(request.url).searchParams.get("workspace") ?? undefined,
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
      explicitWorkspace: true,
      workspaceId: new URL(request.url).searchParams.get("workspace") ?? undefined,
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

export function studioListFilters(url: URL): {
  status?: import("../../../../../../core/shared/production_kernel").CoreExecutionStatus;
  search?: string;
} {
  const params = url.searchParams;
  const status = params.get("status");
  const search = params.get("q")?.trim();
  const limit = params.get("limit");
  if (["q", "status", "limit"].some((key) => params.getAll(key).length > 1) ||
      (limit !== null && !/^(?:[1-9][0-9]?|100)$/.test(limit)) ||
      (search && search.length > 200)) {
    throw new DomainError("INVALID_QUERY", "Expected one bounded search, status and limit.", 400);
  }
  if (status !== null && status !== "PENDING" && status !== "RUNNING" &&
      status !== "COMPLETED" && status !== "DEGRADED" && status !== "FAILED") {
    throw new DomainError("INVALID_QUERY", "Unknown execution status.", 400);
  }
  return { ...(status ? { status } : {}), ...(search ? { search } : {}) };
}
