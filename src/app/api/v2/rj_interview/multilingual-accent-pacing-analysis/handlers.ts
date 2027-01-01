import { callbackTarget, deliverPacingRevision } from "../../../../../../core/multilingual/pacing-callback";
import crypto from "node:crypto";
import {
  authenticateServerRequest,
  noStoreJson,
  type AuthLookupPort,
} from "@/lib/server-auth-guard";
import { createMultilingualPacingSupabaseRepository } from "../../../../../../core/multilingual/multilingual_accent_pacing_analysis_adapter";
import type {
  AccentPacingPayload,
  CreateAccentPacingInput,
  UpdateAccentPacingInput,
} from "../../../../../../core/multilingual/multilingual_accent_pacing_analysis_schema";
import {
  MULTILINGUAL_PACING_FEATURE_ID,
  MultilingualAccentPacingService,
} from "../../../../../../core/multilingual/multilingual_accent_pacing_analysis_service";
import {
  buildSseProgressResponse,
  DomainError,
  type CoreStateRepository,
} from "../../../../../../core/shared/production_kernel";

export interface MultilingualPacingRouteDeps {
  service?: MultilingualAccentPacingService;
  repository?: CoreStateRepository<AccentPacingPayload>;
  authLookup?: AuthLookupPort;
}

export interface MultilingualPacingRouteHandlers {
  GET(request: Request): Promise<Response>;
  POST(request: Request): Promise<Response>;
  PATCH(request: Request): Promise<Response>;
  DELETE(request: Request): Promise<Response>;
}

function isSseRequest(request: Request): boolean {
  const url = new URL(request.url);
  return url.searchParams.get("stream") === "sse";
}

async function parseJsonBody(request: Request): Promise<Record<string, unknown>> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new DomainError(
      "INVALID_JSON",
      "Request body must be valid JSON.",
      400,
    );
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new DomainError(
      "INVALID_JSON",
      "Request body must be a JSON object.",
      400,
    );
  }
  return raw as Record<string, unknown>;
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
        code: "INTERNAL_SERVER_ERROR",
        message: "An unexpected error occurred.",
      },
    },
    { status: 500 },
  );
}

export function createMultilingualPacingRouteHandlers(
  deps: MultilingualPacingRouteDeps = {},
): MultilingualPacingRouteHandlers {
  const service =
    deps.service ??
    new MultilingualAccentPacingService({
      repository:
        deps.repository ?? createMultilingualPacingSupabaseRepository(),
    });

  return {
    async GET(request: Request): Promise<Response> {
      const auth = await authenticateServerRequest(request, {
        explicitWorkspace: true,
        workspaceId: new URL(request.url).searchParams.get("workspace") ?? undefined,
        requiredPermission: "core:read",
        lookup: deps.authLookup,
      });
      if (!auth.ok) {
        return auth.response;
      }

      try {
        const url = new URL(request.url);
        const id = url.searchParams.get("id");
        const sse = isSseRequest(request);

        if (id) {
          const record = await service.getById(auth.principal, id);
          if (sse) {
            return buildSseProgressResponse([
              {
                event: "progress",
                data: {
                  featureId: MULTILINGUAL_PACING_FEATURE_ID,
                  stage: "fetched",
                  id: record.id,
                },
              },
              {
                event: "completed",
                data: { data: record },
              },
            ]);
          }
          return noStoreJson({ data: record }, { status: 200 });
        }

        const rawLimit = url.searchParams.get("limit");
        const limit = rawLimit !== null ? Number(rawLimit) : 50;
        const records = await service.list(auth.principal, limit, studioListFilters(url));

        if (sse) {
          return buildSseProgressResponse([
            {
              event: "progress",
              data: {
                featureId: MULTILINGUAL_PACING_FEATURE_ID,
                stage: "listed",
                count: records.length,
              },
            },
            {
              event: "completed",
              data: { data: records, count: records.length },
            },
          ]);
        }

        return noStoreJson(
          { data: records, count: records.length },
          { status: 200 },
        );
      } catch (error) {
        return handleRouteError(error);
      }
    },

    async POST(request: Request): Promise<Response> {
      const auth = await authenticateServerRequest(request, {
        explicitWorkspace: true,
        workspaceId: new URL(request.url).searchParams.get("workspace") ?? undefined,
        requiredPermission: "core:write",
        lookup: deps.authLookup,
      });
      if (!auth.ok) {
        return auth.response;
      }

      try {
        const body = await parseJsonBody(request);
        const headerKey =
          request.headers.get("idempotency-key") ??
          request.headers.get("x-idempotency-key");
        const bodyKey =
          typeof body.idempotencyKey === "string"
            ? body.idempotencyKey
            : undefined;
        const idempotencyKey = (
          headerKey ??
          bodyKey ??
          crypto.randomUUID()
        ).trim();

        callbackTarget(auth.principal.tenantId, body.webhookUrl);
        const result = await service.analyze(
          auth.principal,
          body as unknown as CreateAccentPacingInput,
          idempotencyKey,
        );
        await deliverPacingRevision(result.record);

        if (isSseRequest(request)) {
          return buildSseProgressResponse([
            {
              event: "progress",
              data: {
                featureId: MULTILINGUAL_PACING_FEATURE_ID,
                stage: "validated",
                sessionId: result.record.payload_json.sessionId,
                locale: result.record.payload_json.locale,
              },
            },
            {
              event: "progress",
              data: {
                featureId: MULTILINGUAL_PACING_FEATURE_ID,
                stage: "analyzed",
                wordsPerMinute: result.record.payload_json.wordsPerMinute,
                pacingBand: result.record.payload_json.pacingBand,
                intelligibilityScore:
                  result.record.payload_json.intelligibilityScore,
                degraded: result.degraded,
              },
            },
            {
              event: "completed",
              data: {
                data: result.record,
                event: result.event,
                idempotentReplay: result.idempotentReplay,
                degraded: result.degraded,
              },
            },
          ]);
        }

        return noStoreJson(
          {
            data: result.record,
            event: result.event,
            idempotentReplay: result.idempotentReplay,
            degraded: result.degraded,
          },
          { status: result.idempotentReplay ? 200 : 201 },
        );
      } catch (error) {
        return handleRouteError(error);
      }
    },

    async PATCH(request: Request): Promise<Response> {
      const auth = await authenticateServerRequest(request, {
        explicitWorkspace: true,
        workspaceId: new URL(request.url).searchParams.get("workspace") ?? undefined,
        requiredPermission: "core:write",
        lookup: deps.authLookup,
      });
      if (!auth.ok) {
        return auth.response;
      }

      try {
        const body = await parseJsonBody(request);
        const result = await service.update(
          auth.principal,
          body as unknown as UpdateAccentPacingInput,
        );
        await deliverPacingRevision(result.record);

        if (isSseRequest(request)) {
          return buildSseProgressResponse([
            {
              event: "progress",
              data: {
                featureId: MULTILINGUAL_PACING_FEATURE_ID,
                stage: "updated",
                id: result.record.id,
                version: result.record.version,
              },
            },
            {
              event: "completed",
              data: {
                data: result.record,
                event: result.event,
                degraded: result.degraded,
              },
            },
          ]);
        }

        return noStoreJson(
          {
            data: result.record,
            event: result.event,
            degraded: result.degraded,
          },
          { status: 200 },
        );
      } catch (error) {
        return handleRouteError(error);
      }
    },

    async DELETE(request: Request): Promise<Response> {
      const auth = await authenticateServerRequest(request, {
        explicitWorkspace: true,
        workspaceId: new URL(request.url).searchParams.get("workspace") ?? undefined,
        requiredPermission: "core:delete",
        lookup: deps.authLookup,
      });
      if (!auth.ok) {
        return auth.response;
      }

      try {
        const url = new URL(request.url);
        let id = url.searchParams.get("id");
        if (!id) {
          const body = await parseJsonBody(request);
          id = typeof body.id === "string" ? body.id : "";
        }

        const result = await service.remove(auth.principal, id);

        if (isSseRequest(request)) {
          return buildSseProgressResponse([
            {
              event: "completed",
              data: { data: result },
            },
          ]);
        }

        return noStoreJson({ data: result }, { status: 200 });
      } catch (error) {
        return handleRouteError(error);
      }
    },
  };
}

const defaultHandlers = createMultilingualPacingRouteHandlers();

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
