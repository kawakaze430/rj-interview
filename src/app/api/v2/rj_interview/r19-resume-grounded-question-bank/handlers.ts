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
import { createQuestionBankSupabaseRepository } from "../../../../../../core/r19/r19_resume_grounded_question_bank_adapter";
import {
  CreateQuestionBankSchema,
  DeleteQuestionBankSchema,
  UpdateQuestionBankSchema,
  type QuestionBankPayload,
} from "../../../../../../core/r19/r19_resume_grounded_question_bank_schema";
import { R19ResumeGroundedQuestionBankService } from "../../../../../../core/r19/r19_resume_grounded_question_bank_service";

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

export function createQuestionBankRouteHandlers(deps?: {
  repository?: CoreStateRepository<QuestionBankPayload>;
  authLookup?: AuthLookupPort;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}) {
  const repository = deps?.repository ?? createQuestionBankSupabaseRepository();
  const service = new R19ResumeGroundedQuestionBankService({
    repository,
    circuitBreaker: deps?.circuitBreaker,
    rateLimiter: deps?.rateLimiter,
  });

  async function GET(request: Request): Promise<Response> {
    const auth = await authenticateServerRequest(request, {
      explicitWorkspace: true,
      workspaceId: new URL(request.url).searchParams.get("workspace") ?? undefined,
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
        studioListFilters(url),
      );
      return noStoreJson({ data: items, count: items.length }, { status: 200 });
    } catch (err) {
      return handleRouteError(err);
    }
  }

  async function POST(request: Request): Promise<Response> {
    const auth = await authenticateServerRequest(request, {
      explicitWorkspace: true,
      workspaceId: new URL(request.url).searchParams.get("workspace") ?? undefined,
      requiredPermission: "core:write",
      lookup: deps?.authLookup,
    });
    if (!auth.ok) return auth.response;

    try {
      const body = await request.json().catch(() => null);
      const parsed = CreateQuestionBankSchema.safeParse(body);
      if (!parsed.success) {
        return noStoreJson(
          {
            error: {
              code: "VALIDATION_ERROR",
              message: "Invalid R19 Resume-Grounded Question Bank payload.",
              issues: parsed.error.issues,
            },
          },
          { status: 400 },
        );
      }

      const idempotencyKey =
        request.headers.get("idempotency-key")?.trim() ||
        crypto.randomUUID();
      const result = await service.createBank(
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
          { event: "progress", data: { stage: "policy_dag_verified", percent: 50 } },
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
        {
          data: result.record,
          event: result.event,
          replayed: result.replayed,
        },
        { status: result.replayed ? 200 : 201 },
      );
    } catch (err) {
      return handleRouteError(err);
    }
  }

  async function PATCH(request: Request): Promise<Response> {
    const auth = await authenticateServerRequest(request, {
      explicitWorkspace: true,
      workspaceId: new URL(request.url).searchParams.get("workspace") ?? undefined,
      requiredPermission: "core:write",
      lookup: deps?.authLookup,
    });
    if (!auth.ok) return auth.response;

    try {
      const body = await request.json().catch(() => null);
      const parsed = UpdateQuestionBankSchema.safeParse(body);
      if (!parsed.success) {
        return noStoreJson(
          {
            error: {
              code: "VALIDATION_ERROR",
              message: "Invalid question bank update payload.",
              issues: parsed.error.issues,
            },
          },
          { status: 400 },
        );
      }
      const result = await service.updateBank(auth.principal, parsed.data);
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
      explicitWorkspace: true,
      workspaceId: new URL(request.url).searchParams.get("workspace") ?? undefined,
      requiredPermission: "core:delete",
      lookup: deps?.authLookup,
    });
    if (!auth.ok) return auth.response;

    try {
      const url = new URL(request.url);
      const idParam = url.searchParams.get("id");
      const rawBody = idParam ? { id: idParam } : await request.json().catch(() => null);
      const parsed = DeleteQuestionBankSchema.safeParse(rawBody);
      if (!parsed.success) {
        return noStoreJson(
          {
            error: {
              code: "VALIDATION_ERROR",
              message: "Valid UUID 'id' is required to delete question bank.",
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

const defaultHandlers = createQuestionBankRouteHandlers();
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
