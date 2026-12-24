import crypto from "node:crypto";
import { createReadinessScorecardSupabaseRepository } from "../../../../../../core/candidate/candidate_readiness_scorecards_adapter";
import type { ReadinessScorecardPayload } from "../../../../../../core/candidate/candidate_readiness_scorecards_schema";
import { CandidateReadinessScorecardsService } from "../../../../../../core/candidate/candidate_readiness_scorecards_service";
import {
  DomainError,
  buildSseProgressResponse,
  type CoreStateRepository,
  type TenantCircuitBreaker,
  type TenantTokenBucketLimiter,
} from "../../../../../../core/shared/production_kernel";
import {
  authenticateServerRequest,
  noStoreJson,
  type AuthLookupPort,
} from "../../../../../lib/server-auth-guard";

export const dynamic = "force-dynamic";

export interface ReadinessScorecardRouteDeps {
  repository?: CoreStateRepository<ReadinessScorecardPayload>;
  authLookup?: AuthLookupPort;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export interface ReadinessScorecardRouteHandlers {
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
        message: "An unexpected error occurred.",
      },
    },
    { status: 500 },
  );
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new DomainError("INVALID_JSON", "Request body must be valid JSON.", 400);
  }
}

function wantsSseStream(request: Request, url: URL): boolean {
  if (url.searchParams.get("stream") === "sse") {
    return true;
  }
  const accept = request.headers.get("accept") ?? "";
  return accept.includes("text/event-stream");
}

export function createReadinessScorecardRouteHandlers(
  deps: ReadinessScorecardRouteDeps = {},
): ReadinessScorecardRouteHandlers {
  const service = new CandidateReadinessScorecardsService({
    repository: deps.repository ?? createReadinessScorecardSupabaseRepository(),
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
  });

  const GET = async (request: Request): Promise<Response> => {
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
        const data = await service.getById(auth.principal, id);
        return noStoreJson({ data }, { status: 200 });
      }

      const rawLimit = url.searchParams.get("limit");
      const parsedLimit = rawLimit !== null ? Number(rawLimit) : undefined;
      const data = await service.list(auth.principal, parsedLimit);
      return noStoreJson({ data, count: data.length }, { status: 200 });
    } catch (error: unknown) {
      return handleRouteError(error);
    }
  };

  const POST = async (request: Request): Promise<Response> => {
    const auth = await authenticateServerRequest(request, {
      requiredPermission: "core:write",
      lookup: deps.authLookup,
    });
    if (!auth.ok) {
      return auth.response;
    }

    try {
      const url = new URL(request.url);
      const body = await parseJsonBody(request);
      const headerKey =
        request.headers.get("idempotency-key") ??
        request.headers.get("x-idempotency-key");
      const idempotencyKey =
        headerKey && headerKey.trim().length > 0
          ? headerKey.trim()
          : crypto.randomUUID();

      const result = await service.createScorecard(
        auth.principal,
        body,
        idempotencyKey,
      );

      if (wantsSseStream(request, url)) {
        return buildSseProgressResponse([
          {
            event: "isolate.started",
            data: {
              candidateRef: result.data.payload_json.candidateRef,
              roleTarget: result.data.payload_json.roleTarget,
              abiVersion: result.data.payload_json.abiVersion,
            },
          },
          {
            event: "scorecard.evaluated",
            data: {
              id: result.data.id,
              weightedReadinessScore:
                result.data.payload_json.weightedReadinessScore,
              hireBand: result.data.payload_json.hireBand,
              degradedMode: result.data.payload_json.degradedMode,
              abiDigest: result.data.payload_json.isolate.abiDigest,
            },
          },
          {
            event: "scorecard.completed",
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
    } catch (error: unknown) {
      return handleRouteError(error);
    }
  };

  const PATCH = async (request: Request): Promise<Response> => {
    const auth = await authenticateServerRequest(request, {
      requiredPermission: "core:write",
      lookup: deps.authLookup,
    });
    if (!auth.ok) {
      return auth.response;
    }

    try {
      const body = await parseJsonBody(request);
      const result = await service.updateScorecard(auth.principal, body);
      return noStoreJson(
        {
          data: result.data,
          event: result.event,
        },
        { status: 200 },
      );
    } catch (error: unknown) {
      return handleRouteError(error);
    }
  };

  const DELETE = async (request: Request): Promise<Response> => {
    const auth = await authenticateServerRequest(request, {
      requiredPermission: "core:delete",
      lookup: deps.authLookup,
    });
    if (!auth.ok) {
      return auth.response;
    }

    try {
      const url = new URL(request.url);
      let id = url.searchParams.get("id") ?? "";
      if (!id) {
        const body = await parseJsonBody(request);
        if (
          body &&
          typeof body === "object" &&
          "id" in body &&
          typeof (body as { id?: unknown }).id === "string"
        ) {
          id = (body as { id: string }).id;
        }
      }

      const result = await service.remove(auth.principal, id);
      return noStoreJson(
        {
          deleted: result.deleted,
          id: result.id,
        },
        { status: 200 },
      );
    } catch (error: unknown) {
      return handleRouteError(error);
    }
  };

  return { GET, POST, PATCH, DELETE };
}

const defaultHandlers = createReadinessScorecardRouteHandlers();

export const GET = defaultHandlers.GET;
export const POST = defaultHandlers.POST;
export const PATCH = defaultHandlers.PATCH;
export const DELETE = defaultHandlers.DELETE;
