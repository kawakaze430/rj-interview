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
import { createCrdtPresenceRepository } from "../../../../../../collab/crdt/r11_crdt_multiplayer_co_editing_presence_adapter";
import {
  CreateCrdtSnapshotInputSchema,
  DeleteCrdtSnapshotQuerySchema,
  GetCrdtSnapshotQuerySchema,
  PatchCrdtSnapshotInputSchema,
  R04_F22_FEATURE_ID,
  type CrdtSnapshotPayload,
} from "../../../../../../collab/crdt/r11_crdt_multiplayer_co_editing_presence_schema";
import { CrdtMultiplayerPresenceService } from "../../../../../../collab/crdt/r11_crdt_multiplayer_co_editing_presence_service";

export const dynamic = "force-dynamic";

export interface CrdtPresenceRouteDeps {
  repository?: CoreStateRepository<CrdtSnapshotPayload>;
  authLookup?: AuthLookupPort;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export interface CrdtPresenceRouteHandlers {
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
        message: "Unexpected error processing CRDT co-editing presence request.",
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

export function createCrdtPresenceRouteHandlers(
  deps: CrdtPresenceRouteDeps = {},
): CrdtPresenceRouteHandlers {
  const repository = deps.repository ?? createCrdtPresenceRepository();
  const service = new CrdtMultiplayerPresenceService({
    repository,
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
      const parsed = GetCrdtSnapshotQuerySchema.safeParse({
        id: url.searchParams.get("id") ?? undefined,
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

      if (parsed.data.id) {
        const result = await service.getSnapshot(
          auth.principal.tenantId,
          parsed.data.id,
        );
        return noStoreJson(
          {
            featureId: R04_F22_FEATURE_ID,
            item: result.item,
          },
          {
            status: 200,
            headers: {
              "X-RateLimit-Remaining": String(result.rateLimit.remaining),
            },
          },
        );
      }

      const result = await service.listSnapshots(
        auth.principal.tenantId,
        parsed.data.limit,
      );
      return noStoreJson(
        {
          featureId: R04_F22_FEATURE_ID,
          items: result.items,
          count: result.items.length,
        },
        {
          status: 200,
          headers: {
            "X-RateLimit-Remaining": String(result.rateLimit.remaining),
          },
        },
      );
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

    const jsonBody = await parseJsonBody(request);
    if (!jsonBody.ok) return jsonBody.response;

    const parsed = CreateCrdtSnapshotInputSchema.safeParse(jsonBody.data);
    if (!parsed.success) {
      return noStoreJson(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid CRDT snapshot payload.",
            issues: parsed.error.issues,
          },
        },
        { status: 400 },
      );
    }

    const rawIdempotencyKey =
      request.headers.get("idempotency-key") ??
      request.headers.get("Idempotency-Key");
    const idempotencyKey =
      rawIdempotencyKey && rawIdempotencyKey.trim().length > 0
        ? rawIdempotencyKey.trim()
        : crypto.randomUUID();

    try {
      const result = await service.createSnapshot(
        {
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
          idempotencyKey,
        },
        parsed.data,
      );

      return noStoreJson(
        {
          featureId: R04_F22_FEATURE_ID,
          replayed: result.replayed,
          item: result.row,
          event: result.event,
        },
        {
          status: result.replayed ? 200 : 201,
          headers: {
            "Idempotency-Key": idempotencyKey,
            "X-Idempotent-Replay": String(result.replayed),
            "X-RateLimit-Remaining": String(result.rateLimit.remaining),
          },
        },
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

    const jsonBody = await parseJsonBody(request);
    if (!jsonBody.ok) return jsonBody.response;

    const parsed = PatchCrdtSnapshotInputSchema.safeParse(jsonBody.data);
    if (!parsed.success) {
      return noStoreJson(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid CRDT snapshot update payload.",
            issues: parsed.error.issues,
          },
        },
        { status: 400 },
      );
    }

    try {
      const result = await service.updateSnapshot(
        {
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
        },
        parsed.data,
      );

      return noStoreJson(
        {
          featureId: R04_F22_FEATURE_ID,
          item: result.row,
          event: result.event,
        },
        {
          status: 200,
          headers: {
            "X-RateLimit-Remaining": String(result.rateLimit.remaining),
          },
        },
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
    let rawId: unknown = url.searchParams.get("id") ?? undefined;
    if (rawId === undefined) {
      try {
        const body: unknown = await request.json();
        if (body && typeof body === "object" && "id" in body) {
          rawId = (body as { id?: unknown }).id;
        }
      } catch {
        // Ignore empty or non-JSON body on DELETE; schema validation will report missing id.
      }
    }

    const parsed = DeleteCrdtSnapshotQuerySchema.safeParse({ id: rawId });
    if (!parsed.success) {
      return noStoreJson(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Valid snapshot id is required for deletion.",
            issues: parsed.error.issues,
          },
        },
        { status: 400 },
      );
    }

    try {
      const result = await service.deleteSnapshot(
        {
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
        },
        parsed.data.id,
      );

      return noStoreJson(
        {
          featureId: R04_F22_FEATURE_ID,
          deleted: result.deleted,
          id: result.id,
          event: result.event,
        },
        {
          status: 200,
          headers: {
            "X-RateLimit-Remaining": String(result.rateLimit.remaining),
          },
        },
      );
    } catch (error) {
      return handleRouteError(error);
    }
  }

  return { GET, POST, PATCH, DELETE };
}

const defaultHandlers = createCrdtPresenceRouteHandlers();

export const GET = defaultHandlers.GET;
export const POST = defaultHandlers.POST;
export const PATCH = defaultHandlers.PATCH;
export const DELETE = defaultHandlers.DELETE;
