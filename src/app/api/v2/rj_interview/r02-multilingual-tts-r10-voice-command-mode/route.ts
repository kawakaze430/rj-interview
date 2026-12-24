import { z } from "zod";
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
import {
  CreateMultilingualVoiceSessionSchema,
  UpdateMultilingualVoiceSessionSchema,
  type MultilingualVoiceSessionPayload,
} from "../../../../../../voice/multimodal/r02_multilingual_tts_r10_voice_command_mode_schema";
import { createMultilingualVoiceService } from "../../../../../../voice/multimodal/r02_multilingual_tts_r10_voice_command_mode_service";

export interface MultilingualVoiceRouteDeps {
  repository?: CoreStateRepository<MultilingualVoiceSessionPayload>;
  authLookup?: AuthLookupPort;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

const IdQuerySchema = z.object({
  id: z.string().min(1).max(128),
});

const ListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

function handleRouteError(error: unknown): Response {
  if (error instanceof DomainError) {
    return noStoreJson(
      {
        error: {
          code: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
        },
      },
      { status: error.status },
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

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new DomainError(
      "INVALID_JSON",
      "Request body must be valid JSON.",
      400,
    );
  }
}

export function createMultilingualVoiceRouteHandlers(
  deps: MultilingualVoiceRouteDeps = {},
): {
  GET: (request: Request) => Promise<Response>;
  POST: (request: Request) => Promise<Response>;
  PATCH: (request: Request) => Promise<Response>;
  DELETE: (request: Request) => Promise<Response>;
} {
  const service = createMultilingualVoiceService({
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

    try {
      const url = new URL(request.url);
      const id = url.searchParams.get("id");
      if (id !== null) {
        const parsedId = IdQuerySchema.safeParse({ id });
        if (!parsedId.success) {
          return noStoreJson(
            {
              error: {
                code: "VALIDATION_ERROR",
                message: "Invalid 'id' query parameter.",
                details: { issues: parsedId.error.issues },
              },
            },
            { status: 400 },
          );
        }
        const row = await service.getSession(
          auth.principal.tenantId,
          parsedId.data.id,
        );
        return noStoreJson({ data: row }, { status: 200 });
      }

      const rawLimit = url.searchParams.get("limit");
      const parsedList = ListQuerySchema.safeParse({
        limit: rawLimit === null ? undefined : rawLimit,
      });
      if (!parsedList.success) {
        return noStoreJson(
          {
            error: {
              code: "VALIDATION_ERROR",
              message: "Invalid 'limit' query parameter.",
              details: { issues: parsedList.error.issues },
            },
          },
          { status: 400 },
        );
      }

      const rows = await service.listSessions(
        auth.principal.tenantId,
        parsedList.data.limit,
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

    try {
      const idempotencyKey = request.headers.get("idempotency-key")?.trim();
      if (!idempotencyKey || idempotencyKey.length > 128) {
        return noStoreJson(
          {
            error: {
              code: "MISSING_IDEMPOTENCY_KEY",
              message:
                "A valid 'Idempotency-Key' header (1-128 characters) is required.",
            },
          },
          { status: 400 },
        );
      }

      const rawBody = await parseJsonBody(request);
      const parsed = CreateMultilingualVoiceSessionSchema.safeParse(rawBody);
      if (!parsed.success) {
        return noStoreJson(
          {
            error: {
              code: "VALIDATION_ERROR",
              message: "Invalid request payload.",
              details: { issues: parsed.error.issues },
            },
          },
          { status: 400 },
        );
      }

      const result = await service.createSession({
        tenantId: auth.principal.tenantId,
        actorId: auth.principal.actorId,
        idempotencyKey,
        payload: parsed.data,
      });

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

    try {
      const rawBody = await parseJsonBody(request);
      const parsed = UpdateMultilingualVoiceSessionSchema.safeParse(rawBody);
      if (!parsed.success) {
        return noStoreJson(
          {
            error: {
              code: "VALIDATION_ERROR",
              message: "Invalid update payload.",
              details: { issues: parsed.error.issues },
            },
          },
          { status: 400 },
        );
      }

      const result = await service.updateSession({
        tenantId: auth.principal.tenantId,
        actorId: auth.principal.actorId,
        payload: parsed.data,
      });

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

    try {
      const url = new URL(request.url);
      const parsedId = IdQuerySchema.safeParse({
        id: url.searchParams.get("id") ?? "",
      });
      if (!parsedId.success) {
        return noStoreJson(
          {
            error: {
              code: "VALIDATION_ERROR",
              message: "A valid 'id' query parameter is required.",
              details: { issues: parsedId.error.issues },
            },
          },
          { status: 400 },
        );
      }

      const result = await service.deleteSession({
        tenantId: auth.principal.tenantId,
        actorId: auth.principal.actorId,
        id: parsedId.data.id,
      });

      return noStoreJson({ data: result }, { status: 200 });
    } catch (error) {
      return handleRouteError(error);
    }
  }

  return { GET, POST, PATCH, DELETE };
}

const defaultHandlers = createMultilingualVoiceRouteHandlers();

export const GET = defaultHandlers.GET;
export const POST = defaultHandlers.POST;
export const PATCH = defaultHandlers.PATCH;
export const DELETE = defaultHandlers.DELETE;
