import crypto from "node:crypto";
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
import {
  CreateOcrIngestionInputSchema,
  DeleteOcrIngestionSchema,
  QueryOcrIngestionSchema,
  UpdateOcrIngestionInputSchema,
  type OcrExtractionPayload,
} from "../../../../../../ingest/ocr/r34_neural_ocr_r43_attachment_ingestion_schema";
import { createOcrIngestionService } from "../../../../../../ingest/ocr/r34_neural_ocr_r43_attachment_ingestion_service";

export interface OcrIngestionRouteDeps {
  repository?: CoreStateRepository<OcrExtractionPayload>;
  authLookup?: AuthLookupPort;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export interface OcrIngestionRouteHandlers {
  GET(request: Request): Promise<Response>;
  POST(request: Request): Promise<Response>;
  PATCH(request: Request): Promise<Response>;
  DELETE(request: Request): Promise<Response>;
}

function handleRouteError(error: unknown): Response {
  if (error instanceof DomainError) {
    const headers: Record<string, string> = {};
    const retryAfter = error.details?.retryAfterSeconds;
    if (error.status === 429 && typeof retryAfter === "number") {
      headers["Retry-After"] = String(retryAfter);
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
        message: "Unexpected error processing OCR ingestion request.",
      },
    },
    { status: 500 },
  );
}

async function parseJsonBody(request: Request): Promise<
  | { ok: true; data: unknown }
  | { ok: false; response: Response }
> {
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

export function createOcrIngestionRouteHandlers(
  deps: OcrIngestionRouteDeps = {},
): OcrIngestionRouteHandlers {
  const service = createOcrIngestionService({
    repository: deps.repository,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
  });

  async function GET(request: Request): Promise<Response> {
    const auth = await authenticateServerRequest(request, {
      requiredPermission: "core:read",
      lookup: deps.authLookup,
    });
    if (!auth.ok) return auth.response;

    const url = new URL(request.url);
    const parsedQuery = QueryOcrIngestionSchema.safeParse({
      id: url.searchParams.get("id") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
    });

    if (!parsedQuery.success) {
      return noStoreJson(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid query parameters.",
            details: { issues: parsedQuery.error.issues },
          },
        },
        { status: 400 },
      );
    }

    try {
      if (parsedQuery.data.id) {
        const row = await service.getJob(
          auth.principal.tenantId,
          parsedQuery.data.id,
        );
        if (!row) {
          return noStoreJson(
            {
              error: {
                code: "NOT_FOUND",
                message: `OCR extraction job '${parsedQuery.data.id}' not found.`,
              },
            },
            { status: 404 },
          );
        }
        return noStoreJson({ data: row }, { status: 200 });
      }

      const rows = await service.listJobs(
        auth.principal.tenantId,
        parsedQuery.data.limit,
      );
      return noStoreJson({ data: rows }, { status: 200 });
    } catch (error) {
      return handleRouteError(error);
    }
  }

  async function POST(request: Request): Promise<Response> {
    const auth = await authenticateServerRequest(request, {
      requiredPermission: "core:write",
      lookup: deps.authLookup,
    });
    if (!auth.ok) return auth.response;

    const bodyResult = await parseJsonBody(request);
    if (!bodyResult.ok) return bodyResult.response;

    const parsedBody = CreateOcrIngestionInputSchema.safeParse(bodyResult.data);
    if (!parsedBody.success) {
      return noStoreJson(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid OCR ingestion payload.",
            details: { issues: parsedBody.error.issues },
          },
        },
        { status: 400 },
      );
    }

    const idempotencyKey =
      request.headers.get("idempotency-key")?.trim() || crypto.randomUUID();

    try {
      const result = await service.ingestAttachment(
        {
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
          idempotencyKey,
        },
        parsedBody.data,
      );

      return noStoreJson(
        {
          data: result.data,
          event: result.event,
          replayed: result.replayed,
        },
        { status: result.replayed ? 200 : 201 },
      );
    } catch (error) {
      return handleRouteError(error);
    }
  }

  async function PATCH(request: Request): Promise<Response> {
    const auth = await authenticateServerRequest(request, {
      requiredPermission: "core:write",
      lookup: deps.authLookup,
    });
    if (!auth.ok) return auth.response;

    const bodyResult = await parseJsonBody(request);
    if (!bodyResult.ok) return bodyResult.response;

    const parsedBody = UpdateOcrIngestionInputSchema.safeParse(bodyResult.data);
    if (!parsedBody.success) {
      return noStoreJson(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid OCR ingestion update payload.",
            details: { issues: parsedBody.error.issues },
          },
        },
        { status: 400 },
      );
    }

    try {
      const result = await service.updateJob(
        {
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
        },
        parsedBody.data,
      );
      return noStoreJson(
        {
          data: result.data,
          event: result.event,
        },
        { status: 200 },
      );
    } catch (error) {
      return handleRouteError(error);
    }
  }

  async function DELETE(request: Request): Promise<Response> {
    const auth = await authenticateServerRequest(request, {
      requiredPermission: "core:delete",
      lookup: deps.authLookup,
    });
    if (!auth.ok) return auth.response;

    const url = new URL(request.url);
    const queryId = url.searchParams.get("id");
    let rawInput: unknown = queryId ? { id: queryId } : undefined;

    if (!rawInput) {
      const bodyResult = await parseJsonBody(request);
      if (!bodyResult.ok) return bodyResult.response;
      rawInput = bodyResult.data;
    }

    const parsed = DeleteOcrIngestionSchema.safeParse(rawInput);
    if (!parsed.success) {
      return noStoreJson(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid delete request parameters.",
            details: { issues: parsed.error.issues },
          },
        },
        { status: 400 },
      );
    }

    try {
      const result = await service.deleteJob(
        {
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
        },
        parsed.data.id,
      );
      return noStoreJson({ data: result }, { status: 200 });
    } catch (error) {
      return handleRouteError(error);
    }
  }

  return { GET, POST, PATCH, DELETE };
}

export const { GET, POST, PATCH, DELETE } = createOcrIngestionRouteHandlers();
