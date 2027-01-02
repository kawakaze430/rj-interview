import { prepareCoachRead } from "../../../../../../core/ai/ai_mock_interview_coach_read";
import crypto from "node:crypto";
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
import { createMockCoachSupabaseRepository } from "../../../../../../core/ai/ai_mock_interview_coach_adapter";
import {
  CreateMockCoachSchema,
  DeleteMockCoachSchema,
  UpdateMockCoachSchema,
  type MockCoachPayload,
} from "../../../../../../core/ai/ai_mock_interview_coach_schema";
import { AiMockInterviewCoachService } from "../../../../../../core/ai/ai_mock_interview_coach_service";
import { createMockCoachPoolHealth } from "../../../../../../core/ai/ai_mock_interview_coach_health";
import { SupabaseMockCoachJobs } from "../../../../../../core/ai/ai_mock_interview_coach_jobs";
import { streamMockCoachCreation } from "../../../../../../core/ai/ai_mock_interview_coach_stream";

import { isSupportedMockCoachRequest } from "../../../../../../core/ai/ai_mock_interview_coach_contract";

function assertSupportedVersion(body: unknown): void {
  if (!isSupportedMockCoachRequest(body)) {
    throw new DomainError("UNSUPPORTED_SCHEMA_VERSION", "Mock coach schemaVersion must be 1.", 400);
  }
}

function handleRouteError(err: unknown): Response {
  if (err instanceof DomainError && (err.status < 500 || err.code === "COACH_STORAGE_UNAVAILABLE")) {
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
        message: "Unexpected internal error.",
      },
    },
    { status: 500 },
  );
}

export function createMockCoachRouteHandlers(deps?: {
  repository?: CoreStateRepository<MockCoachPayload>;
  authLookup?: AuthLookupPort;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}) {
  const repository = deps?.repository ?? createMockCoachSupabaseRepository();
  const service = new AiMockInterviewCoachService({
    repository,
    circuitBreaker: deps?.circuitBreaker,
    rateLimiter: deps?.rateLimiter,
    poolHealth: deps?.repository ? undefined : createMockCoachPoolHealth(),
  });

  // Caller-supplied repositories retain the deterministic unit-test execution port;
  // every default production POST uses durable job storage.
  const jobs = deps?.repository ? null : new SupabaseMockCoachJobs(service, repository);

  async function GET(request: Request): Promise<Response> {
    const read = deps?.repository || deps?.authLookup ? undefined : prepareCoachRead(new URL(request.url));
    const auth = await authenticateServerRequest(request, {
      explicitWorkspace: true,
      workspaceId: new URL(request.url).searchParams.get("workspace") ?? undefined,
      requiredPermission: "core:read",
      lookup: read?.lookup ?? deps?.authLookup,
    });
    if (!auth.ok) return auth.response;

    try {
      const url = new URL(request.url);
      const id = url.searchParams.get("id");
      if (id) {
        const record = read ? read.value() : await service.getById(auth.principal, id);
        if (!record) throw new DomainError("NOT_FOUND", "Mock interview coach session not found.", 404);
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
      assertSupportedVersion(body);
      const parsed = CreateMockCoachSchema.safeParse(body);
      if (!parsed.success) {
        return noStoreJson(
          {
            error: {
              code: "VALIDATION_ERROR",
              message: "Invalid AI Mock Interview Coach payload.",
              issues: parsed.error.issues,
            },
          },
          { status: 400 },
        );
      }

      const idempotencyKey =
        request.headers.get("idempotency-key")?.trim() ||
        crypto.randomUUID();
      let createSession = () =>
        service.createSession(auth.principal, parsed.data, idempotencyKey);
      if (jobs) {
        // Previously persisted sessions (including legacy rows) keep their replay semantics.
        const prior = await repository.findByIdempotencyKey(auth.principal.tenantId, idempotencyKey);
        if (!prior) {
          const jobId = await jobs.enqueue(auth.principal, parsed.data, idempotencyKey);
          createSession = () => jobs.runOrReplay(jobId, auth.principal, parsed.data, idempotencyKey);
        }
      }
      const url = new URL(request.url);
      const wantsSse =
        url.searchParams.get("stream") === "sse" ||
        request.headers.get("accept")?.includes("text/event-stream");
      if (wantsSse) {
        return streamMockCoachCreation(createSession);
      }

      const result = await createSession();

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
      assertSupportedVersion(body);
      const parsed = UpdateMockCoachSchema.safeParse(body);
      if (!parsed.success) {
        return noStoreJson(
          {
            error: {
              code: "VALIDATION_ERROR",
              message: "Invalid checkpoint update payload.",
              issues: parsed.error.issues,
            },
          },
          { status: 400 },
        );
      }
      const result = await service.advanceCheckpoint(auth.principal, parsed.data);
      return noStoreJson(
        { data: result.record, event: result.event, replayed: result.replayed },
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
      assertSupportedVersion(rawBody);
      const parsed = DeleteMockCoachSchema.safeParse(rawBody);
      if (!parsed.success) {
        return noStoreJson(
          {
            error: {
              code: "VALIDATION_ERROR",
              message: "Valid UUID 'id' is required to delete session.",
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

const defaultHandlers = createMockCoachRouteHandlers();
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
