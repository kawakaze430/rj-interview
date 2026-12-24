import crypto from "node:crypto";
import {
  authenticateServerRequest,
  noStoreJson,
  type AuthLookupPort,
} from "@/lib/server-auth-guard";
import {
  buildSseProgressResponse,
  DomainError,
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
  type CoreStateRepository,
} from "../../../../../../core/shared/production_kernel";
import { createPartitionCatalogSupabaseRepository } from "../../../../../../db/storage/postgres_object_store_partitioning_backup_adapter";
import {
  CreatePartitionBackupSchema,
  DeletePartitionBackupSchema,
  UpdatePartitionBackupSchema,
  type PartitionCatalogPayload,
} from "../../../../../../db/storage/postgres_object_store_partitioning_backup_schema";
import { PostgresObjectStorePartitioningBackupService } from "../../../../../../db/storage/postgres_object_store_partitioning_backup_service";

function handleRouteError(err: unknown): Response {
  if (err instanceof DomainError) {
    return noStoreJson(
      {
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        },
      },
      {
        status: err.status,
        headers:
          err.status === 429 && typeof err.details?.retryAfterSeconds === "number"
            ? { "Retry-After": String(err.details.retryAfterSeconds) }
            : undefined,
      },
    );
  }
  return noStoreJson(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: err instanceof Error ? err.message : "Unexpected internal error.",
      },
    },
    { status: 500 },
  );
}

export function createPartitionBackupRouteHandlers(deps?: {
  repository?: CoreStateRepository<PartitionCatalogPayload>;
  authLookup?: AuthLookupPort;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}) {
  const repository = deps?.repository ?? createPartitionCatalogSupabaseRepository();
  const service = new PostgresObjectStorePartitioningBackupService({
    repository,
    circuitBreaker: deps?.circuitBreaker,
    rateLimiter: deps?.rateLimiter,
  });

  async function GET(request: Request): Promise<Response> {
    const auth = await authenticateServerRequest(request, {
      requiredPermission: "core:read",
      lookup: deps?.authLookup,
    });
    if (!auth.ok) return auth.response;

    try {
      const url = new URL(request.url);
      const id = url.searchParams.get("id");
      if (id) {
        const record = await service.getById(auth.principal, id);
        return noStoreJson({ data: record }, { status: 200 });
      }
      const limit = Number(url.searchParams.get("limit") ?? "50");
      const items = await service.list(
        auth.principal,
        Number.isFinite(limit) ? limit : 50,
      );
      return noStoreJson({ data: items, count: items.length }, { status: 200 });
    } catch (err) {
      return handleRouteError(err);
    }
  }

  async function POST(request: Request): Promise<Response> {
    const auth = await authenticateServerRequest(request, {
      requiredPermission: "core:write",
      lookup: deps?.authLookup,
    });
    if (!auth.ok) return auth.response;

    try {
      const body = await request.json().catch(() => null);
      const parsed = CreatePartitionBackupSchema.safeParse(body);
      if (!parsed.success) {
        return noStoreJson(
          {
            error: {
              code: "VALIDATION_ERROR",
              message:
                "Invalid Postgres/Object-Store Partitioning & Backup payload.",
              issues: parsed.error.issues,
            },
          },
          { status: 400 },
        );
      }

      const idempotencyKey =
        request.headers.get("idempotency-key")?.trim() || crypto.randomUUID();
      const result = await service.createPlan(
        auth.principal,
        parsed.data,
        idempotencyKey,
      );

      const url = new URL(request.url);
      const wantsSse =
        url.searchParams.get("stream") === "sse" ||
        request.headers.get("accept")?.includes("text/event-stream");
      if (wantsSse) {
        return buildSseProgressResponse([
          {
            event: "progress",
            data: {
              stage: "partition_and_manifest_computed",
              partitionKey: result.record.payload_json.partitionPlan.partitionKey,
              percent: 50,
            },
          },
          {
            event: "completed",
            data: {
              replayed: result.replayed,
              record: result.record,
              event: result.event,
            },
          },
        ]);
      }

      return noStoreJson(
        { data: result.record, event: result.event, replayed: result.replayed },
        { status: result.replayed ? 200 : 201 },
      );
    } catch (err) {
      return handleRouteError(err);
    }
  }

  async function PATCH(request: Request): Promise<Response> {
    const auth = await authenticateServerRequest(request, {
      requiredPermission: "core:write",
      lookup: deps?.authLookup,
    });
    if (!auth.ok) return auth.response;

    try {
      const body = await request.json().catch(() => null);
      const parsed = UpdatePartitionBackupSchema.safeParse(body);
      if (!parsed.success) {
        return noStoreJson(
          {
            error: {
              code: "VALIDATION_ERROR",
              message: "Invalid partition backup catalog update payload.",
              issues: parsed.error.issues,
            },
          },
          { status: 400 },
        );
      }
      const result = await service.updatePlan(auth.principal, parsed.data);
      return noStoreJson(
        { data: result.record, event: result.event },
        { status: 200 },
      );
    } catch (err) {
      return handleRouteError(err);
    }
  }

  async function DELETE(request: Request): Promise<Response> {
    const auth = await authenticateServerRequest(request, {
      requiredPermission: "core:delete",
      lookup: deps?.authLookup,
    });
    if (!auth.ok) return auth.response;

    try {
      const url = new URL(request.url);
      const idParam = url.searchParams.get("id");
      const rawBody = idParam
        ? { id: idParam }
        : await request.json().catch(() => null);
      const parsed = DeletePartitionBackupSchema.safeParse(rawBody);
      if (!parsed.success) {
        return noStoreJson(
          {
            error: {
              code: "VALIDATION_ERROR",
              message:
                "Valid UUID 'id' is required to delete partition backup catalog entry.",
              issues: parsed.error.issues,
            },
          },
          { status: 400 },
        );
      }
      await service.remove(auth.principal, parsed.data.id);
      return noStoreJson({ deleted: true, id: parsed.data.id }, { status: 200 });
    } catch (err) {
      return handleRouteError(err);
    }
  }

  return { GET, POST, PATCH, DELETE };
}

const defaultHandlers = createPartitionBackupRouteHandlers();
export const GET = defaultHandlers.GET;
export const POST = defaultHandlers.POST;
export const PATCH = defaultHandlers.PATCH;
export const DELETE = defaultHandlers.DELETE;
