import { setTimeout as delay } from "node:timers/promises";
import type { AuthenticatedPrincipal } from "@/lib/server-auth-guard";
import { buildCloudEvent, computeSha256Hex, DomainError, type CoreStateRepository } from "../shared/production_kernel";
import { CreateMockCoachSchema, type CreateMockCoachInput, type MockCoachPayload } from "./ai_mock_interview_coach_schema";
import { compileMockCoachPlan } from "./ai_mock_interview_coach_adapter";
import { AiMockInterviewCoachService, F01_EVENT_TYPE, type MockCoachExecutionResult } from "./ai_mock_interview_coach_service";

const TABLE = "rj_interview_mock_coach_jobs";
type ClaimedJob = {
  id: string; tenant_id: string; actor_id: string; idempotency_key: string;
  request_fingerprint: string; input_json: unknown; lease_id: string;
};
type JobState = { status: string; session_id: string | null; error_code: string | null };

function unavailable(): DomainError {
  return new DomainError("COACH_STORAGE_UNAVAILABLE", "Durable coach job storage is temporarily unavailable.", 503);
}

export class SupabaseMockCoachJobs {
  constructor(private readonly service: AiMockInterviewCoachService,
    private readonly repository: CoreStateRepository<MockCoachPayload>) {}

  async enqueue(principal: AuthenticatedPrincipal, input: CreateMockCoachInput, key: string): Promise<string> {
    // Reject invalid DAGs before durable acceptance and bound keys before any write.
    compileMockCoachPlan(input, false);
    if (!key || key.length > 256) throw new DomainError("VALIDATION_ERROR", "Invalid idempotency key.", 400);
    const { supabaseAdmin } = await import("@/lib/supabase/admin");
    const { data, error } = await supabaseAdmin.rpc("rj_mock_coach_enqueue", {
      p_tenant: principal.tenantId, p_actor: principal.actorId, p_key: key,
      p_fingerprint: computeSha256Hex(input), p_input: input,
    });
    if (error?.code === "P0429") throw new DomainError("RATE_LIMITED", "Coach job queue is full. Try again later.", 429, { retryAfterSeconds: 5 });
    if (error?.code === "P0409") throw new DomainError("IDEMPOTENCY_CONFLICT", "The idempotency key is already in use for a different request.", 409);
    if (error || typeof data?.id !== "string") throw unavailable();
    return data.id;
  }

  async claim(jobId: string | null = null, leaseSeconds = 30): Promise<ClaimedJob | null> {
    const { supabaseAdmin } = await import("@/lib/supabase/admin");
    const { data, error } = await supabaseAdmin.rpc("rj_mock_coach_claim", {
      p_job_id: jobId, p_lease_seconds: leaseSeconds,
    });
    if (error) throw unavailable();
    if (data == null) return null;
    if (!data.id || !data.lease_id || !data.tenant_id || !data.actor_id || !data.idempotency_key) throw unavailable();
    return data as ClaimedJob;
  }

  async finish(job: ClaimedJob, sessionId: string | null, errorCode: string | null, retry: boolean): Promise<boolean> {
    const { supabaseAdmin } = await import("@/lib/supabase/admin");
    const { data, error } = await supabaseAdmin.rpc("rj_mock_coach_finish", {
      p_id: job.id, p_lease: job.lease_id, p_session: sessionId, p_error: errorCode, p_retry: retry,
    });
    if (error || typeof data !== "boolean") throw unavailable();
    return data;
  }

  async execute(job: ClaimedJob): Promise<MockCoachExecutionResult> {
    let result: MockCoachExecutionResult;
    try {
      const parsed = CreateMockCoachSchema.safeParse(job.input_json);
      if (!parsed.success) throw new DomainError("VALIDATION_ERROR", "Stored coach job input is invalid.", 400);
      const input = parsed.data;
      if (computeSha256Hex(input) !== job.request_fingerprint) {
        throw new DomainError("VALIDATION_ERROR", "Stored job did not match its accepted input.", 400);
      }
      // Claims come only from the service-role queue, after the route authorized the original actor.
      const principal: AuthenticatedPrincipal = { actorId: job.actor_id, tenantId: job.tenant_id,
        role: "MEMBER", permissions: ["core:write"], authMethod: "session" };
      result = await this.service.createSession(principal, input, job.idempotency_key);
    } catch (err) {
      const transient = !(err instanceof DomainError) || err.status >= 500 || err.status === 429;
      await this.finish(job, null, err instanceof DomainError ? err.code : "COACH_JOB_FAILED", transient);
      throw err;
    }
    // A lost/expired lease cannot acknowledge the job. The next worker can replay the atomic session write.
    if (!await this.finish(job, result.record.id, null, false)) throw unavailable();
    return result;
  }

  async runNext(): Promise<boolean> {
    const job = await this.claim();
    if (!job) return false;
    await this.execute(job);
    return true;
  }

  private async status(jobId: string, principal: AuthenticatedPrincipal): Promise<JobState> {
    const { supabaseAdmin } = await import("@/lib/supabase/admin");
    const { data, error } = await supabaseAdmin.from(TABLE).select("status,session_id,error_code")
      .eq("id", jobId).eq("tenant_id", principal.tenantId).eq("actor_id", principal.actorId).maybeSingle();
    if (error || !data) throw unavailable();
    return data as JobState;
  }

  async runOrReplay(jobId: string, principal: AuthenticatedPrincipal, input: CreateMockCoachInput, key: string): Promise<MockCoachExecutionResult> {
    const until = Date.now() + 5_000;
    while (Date.now() < until) {
      const state = await this.status(jobId, principal);
      if (state.status === "completed") {
        const row = await this.repository.findByIdempotencyKey(principal.tenantId, key);
        if (!row || row.id !== state.session_id) throw new DomainError("NOT_FOUND", "The accepted coach session no longer exists.", 404);
        if (row.actor_id !== principal.actorId || row.payload_json.createRequestFingerprint !== computeSha256Hex(input)) {
          throw new DomainError("IDEMPOTENCY_CONFLICT", "The idempotency key is already in use for a different request.", 409);
        }
        return { record: row, replayed: true, event: buildCloudEvent({
          source: "/api/v2/rj_interview/ai-mock-interview-coach", type: F01_EVENT_TYPE, subject: row.id,
          tenantId: principal.tenantId, auditChecksum: row.audit_checksum, data: row.payload_json,
        }) };
      }
      if (state.status === "failed") {
        throw new DomainError("COACH_JOB_FAILED", "The accepted coach job could not complete. Start a new session.", 409);
      }
      const job = await this.claim(jobId);
      if (job) {
        if (job.tenant_id !== principal.tenantId || job.actor_id !== principal.actorId || job.idempotency_key !== key) throw unavailable();
        return await this.execute(job);
      }
      await delay(100);
    }
    throw unavailable();
  }
}
