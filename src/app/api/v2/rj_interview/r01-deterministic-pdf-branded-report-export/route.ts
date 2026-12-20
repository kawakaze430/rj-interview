import crypto from "node:crypto";
import { ZodError } from "zod";
import {
  authenticateServerRequest,
  noStoreJson,
  type AuthLookupPort,
} from "@/lib/server-auth-guard";
import {
  DomainError,
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
  type CoreStateRepository,
} from "../../../../../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../../../../../core/shared/supabase_state_repository";
import {
  CreatePdfExportJobInputSchema,
  DeletePdfExportJobInputSchema,
  GetPdfExportJobQuerySchema,
  PDF_EXPORT_FEATURE_ID,
  PDF_EXPORT_TABLE_NAME,
  UpdatePdfExportJobInputSchema,
  type PdfExportJobPayload,
} from "../../../../../../export/pdf/r01_deterministic_pdf_branded_report_export_schema";
import { PdfExportService } from "../../../../../../export/pdf/r01_deterministic_pdf_branded_report_export_service";

export interface PdfExportRouteHandlerDeps {
  repository?: CoreStateRepository<PdfExportJobPayload>;
  authLookup?: AuthLookupPort;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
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
          message: "Invalid request payload or query parameters.",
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
        message: "Unexpected internal server error.",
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

export function createPdfExportRouteHandlers(
  deps: PdfExportRouteHandlerDeps = {},
): {
  GET: (request: Request) => Promise<Response>;
  POST: (request: Request) => Promise<Response>;
  PATCH: (request: Request) => Promise<Response>;
  DELETE: (request: Request) => Promise<Response>;
} {
  const repository =
    deps.repository ??
    createSupabaseStateRepository<PdfExportJobPayload>(PDF_EXPORT_TABLE_NAME);
  const service = new PdfExportService({
    repository,
    circuitBreaker: deps.circuitBreaker ?? new TenantCircuitBreaker(),
    rateLimiter: deps.rateLimiter ?? new TenantTokenBucketLimiter(),
  });

  const GET = async (request: Request): Promise<Response> => {
    const auth = await authenticateServerRequest(request, {
      requiredPermission: "core:read",
      lookup: deps.authLookup,
    });
    if (!auth.ok) return auth.response;

    try {
      const url = new URL(request.url);
      const query = GetPdfExportJobQuerySchema.parse({
        id: url.searchParams.get("id") ?? undefined,
        limit: url.searchParams.get("limit") ?? undefined,
      });

      if (query.id) {
        const job = await service.getJobById(auth.principal.tenantId, query.id);
        return noStoreJson(
          {
            featureId: PDF_EXPORT_FEATURE_ID,
            actorId: auth.principal.actorId,
            job,
          },
          { status: 200 },
        );
      }

      const result = await service.listJobs(
        auth.principal.tenantId,
        query.limit,
      );
      return noStoreJson(
        {
          featureId: PDF_EXPORT_FEATURE_ID,
          actorId: auth.principal.actorId,
          jobs: result.jobs,
          totalConsumedUnits: result.totalConsumedUnits,
        },
        { status: 200 },
      );
    } catch (error: unknown) {
      return handleRouteError(error);
    }
  };

  const POST = async (request: Request): Promise<Response> => {
    const auth = await authenticateServerRequest(request, {
      requiredPermission: "core:write",
      lookup: deps.authLookup,
    });
    if (!auth.ok) return auth.response;

    const parsedBody = await parseJsonBody(request);
    if (!parsedBody.ok) return parsedBody.response;

    try {
      const input = CreatePdfExportJobInputSchema.parse(parsedBody.data);
      const rawIdempotencyKey = request.headers.get("idempotency-key")?.trim();
      if (rawIdempotencyKey && rawIdempotencyKey.length > 128) {
        return noStoreJson(
          {
            error: {
              code: "VALIDATION_ERROR",
              message: "Idempotency-Key header must not exceed 128 characters.",
            },
          },
          { status: 400 },
        );
      }
      const idempotencyKey =
        rawIdempotencyKey && rawIdempotencyKey.length > 0
          ? rawIdempotencyKey
          : crypto.randomUUID();

      const result = await service.createExportJob(
        {
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
          idempotencyKey,
        },
        input,
      );

      return noStoreJson(
        {
          featureId: PDF_EXPORT_FEATURE_ID,
          job: result.row,
          idempotentReplay: result.idempotentReplay,
          event: result.event,
        },
        {
          status: result.idempotentReplay ? 200 : 201,
          headers: result.idempotentReplay
            ? { "X-Idempotent-Replay": "true" }
            : undefined,
        },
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
    if (!auth.ok) return auth.response;

    const parsedBody = await parseJsonBody(request);
    if (!parsedBody.ok) return parsedBody.response;

    try {
      const input = UpdatePdfExportJobInputSchema.parse(parsedBody.data);
      const result = await service.updateExportJob(
        {
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
        },
        input,
      );

      return noStoreJson(
        {
          featureId: PDF_EXPORT_FEATURE_ID,
          job: result.row,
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
    if (!auth.ok) return auth.response;

    try {
      const url = new URL(request.url);
      let rawId: unknown = url.searchParams.get("id") ?? undefined;
      if (rawId === undefined) {
        const text = await request.text();
        if (text.trim().length > 0) {
          let body: unknown;
          try {
            body = JSON.parse(text);
          } catch {
            return noStoreJson(
              {
                error: {
                  code: "INVALID_JSON",
                  message: "Request body must be valid JSON.",
                },
              },
              { status: 400 },
            );
          }
          if (typeof body === "object" && body !== null && "id" in body) {
            rawId = (body as { id?: unknown }).id;
          }
        }
      }

      const input = DeletePdfExportJobInputSchema.parse({ id: rawId });
      const result = await service.deleteExportJob(
        {
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
        },
        input.id,
      );

      return noStoreJson(
        {
          featureId: PDF_EXPORT_FEATURE_ID,
          deleted: result.deleted,
          id: result.id,
          event: result.event,
        },
        { status: 200 },
      );
    } catch (error: unknown) {
      return handleRouteError(error);
    }
  };

  return { GET, POST, PATCH, DELETE };
}

const defaultHandlers = createPdfExportRouteHandlers();

export const GET = defaultHandlers.GET;
export const POST = defaultHandlers.POST;
export const PATCH = defaultHandlers.PATCH;
export const DELETE = defaultHandlers.DELETE;
