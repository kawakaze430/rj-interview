import type { AtomicUsageStateRepository } from "../shared/supabase_state_repository";
import crypto from "node:crypto";
import type { AuthenticatedPrincipal } from "@/lib/server-auth-guard";
import {
  buildCloudEvent,
  computeSha256Hex,
  DomainError,
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
  type CloudEventEnvelope,
  type CoreStateRepository,
  type CoreStateRow,
} from "../shared/production_kernel";
import {
  evaluateQuestionBankPolicy,
  verifyBankRevision,
  updateQuestionBankPolicy,
} from "./r19_resume_grounded_question_bank_adapter";
import type {
  CreateQuestionBankInput,
  QuestionBankPayload,
  UpdateQuestionBankInput,
} from "./r19_resume_grounded_question_bank_schema";

export const F05_EVENT_TYPE =
  "com.vitatalent.r04.r19_resume_grounded_question_bank.v1";

export interface QuestionBankExecutionResult {
  record: CoreStateRow<QuestionBankPayload>;
  event: CloudEventEnvelope<QuestionBankPayload>;
  replayed: boolean;
}

function verified(row: CoreStateRow<QuestionBankPayload>) {
  if (!verifyBankRevision(row.payload_json)) {
    throw new DomainError("INVALID_AUDIT_CHAIN", "Stored revision failed integrity verification.", 409);
  }
  return row;
}

export class R19ResumeGroundedQuestionBankService {
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(
    private readonly deps: {
      repository: CoreStateRepository<QuestionBankPayload>;
      circuitBreaker?: TenantCircuitBreaker;
      rateLimiter?: TenantTokenBucketLimiter;
    },
  ) {
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  async createBank(
    principal: AuthenticatedPrincipal,
    input: CreateQuestionBankInput,
    idempotencyKey: string,
  ): Promise<QuestionBankExecutionResult> {
    const rate = this.rateLimiter.consume(principal.tenantId);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMITED",
        "Tenant rate limit exceeded for R19 Resume-Grounded Question Bank.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }

    const repository = this.deps.repository as CoreStateRepository<QuestionBankPayload> & Partial<AtomicUsageStateRepository<QuestionBankPayload>>;
    const existing = repository.insertWithUsage ? null : await repository.findByIdempotencyKey(
      principal.tenantId,
      idempotencyKey,
    );
    if (existing) {
      if (existing.actor_id !== principal.actorId) {
        throw new DomainError("IDEMPOTENCY_CONFLICT", "Request key already used.", 409);
      }
      return {
        record: verified(existing),
        event: buildCloudEvent({
          source: "/api/v2/rj_interview/r19-resume-grounded-question-bank",
          type: F05_EVENT_TYPE,
          subject: existing.id,
          tenantId: principal.tenantId,
          auditChecksum: existing.audit_checksum,
          data: existing.payload_json,
        }),
        replayed: true,
      };
    }

    const degraded =
      Boolean(input.simulateDegraded) ||
      this.circuitBreaker.isOpen(principal.tenantId);
    const payload = evaluateQuestionBankPolicy(
      input,
      degraded,
      degraded ? "SES-2 deterministic policy fallback active" : undefined,
    );

    const id = crypto.randomUUID();
    const auditChecksum = computeSha256Hex({
      id,
      tenantId: principal.tenantId,
      idempotencyKey,
      headHash: payload.auditChain[payload.auditChain.length - 1]?.entryHash,
      payload,
    });

    const state: Parameters<CoreStateRepository<QuestionBankPayload>["insert"]>[0] = {
      id,
      tenant_id: principal.tenantId,
      actor_id: principal.actorId,
      idempotency_key: idempotencyKey,
      status: degraded ? "DEGRADED" : "COMPLETED",
      payload_json: payload,
      audit_checksum: auditChecksum,
    };
    const commit = repository.insertWithUsage
      ? await repository.insertWithUsage(state, {
          units: 1, eventType: F05_EVENT_TYPE,
          requestFingerprint: computeSha256Hex({ actor: principal.actorId, input: input }),
        })
      : null;
    const record = verified(commit ? commit.row : await repository.insert(state));
    if (!commit) {
      await this.deps.repository.recordUsage({
        tenant_id: principal.tenantId,
        actor_id: principal.actorId,
        feature_id: "R04-F05",
        resource_id: record.id,
        units_consumed: 1,
        event_type: F05_EVENT_TYPE,
        audit_checksum: auditChecksum,
      });
    }

    return {
      record,
      event: buildCloudEvent({
        source: "/api/v2/rj_interview/r19-resume-grounded-question-bank",
        type: F05_EVENT_TYPE,
        subject: record.id,
        tenantId: principal.tenantId,
        auditChecksum: record.audit_checksum,
        data: record.payload_json,
      }),
      replayed: commit?.replayed ?? false,
    };
  }

  async list(
    principal: AuthenticatedPrincipal,
    limit = 50,
    filters?: Parameters<CoreStateRepository<never>["listByTenant"]>[2],
  ): Promise<CoreStateRow<QuestionBankPayload>[]> {
    return (await this.deps.repository.listByTenant(principal.tenantId, limit, filters)).map(verified);
  }

  async getById(
    principal: AuthenticatedPrincipal,
    id: string,
  ): Promise<CoreStateRow<QuestionBankPayload>> {
    const row = await this.deps.repository.findById(principal.tenantId, id);
    if (!row) {
      throw new DomainError("NOT_FOUND", "Resume-grounded question bank not found.", 404);
    }
    return verified(row);
  }

  async updateBank(
    principal: AuthenticatedPrincipal,
    input: UpdateQuestionBankInput,
  ): Promise<QuestionBankExecutionResult> {
    const existing = await this.deps.repository.findById(principal.tenantId, input.id);
    if (!existing) {
      throw new DomainError("NOT_FOUND", "Resume-grounded question bank not found.", 404);
    }

    const degraded =
      Boolean(input.simulateDegraded) ||
      this.circuitBreaker.isOpen(principal.tenantId);
    const nextPayload = updateQuestionBankPolicy(
      existing.payload_json,
      input,
      degraded,
      degraded ? "SES-2 deterministic policy fallback active" : undefined,
    );

    const auditChecksum = computeSha256Hex({
      id: existing.id,
      tenantId: principal.tenantId,
      prevChecksum: existing.audit_checksum,
      version: input.expectedVersion + 1,
      headHash: nextPayload.auditChain[nextPayload.auditChain.length - 1]?.entryHash,
    });

    const updated = await this.deps.repository.updateWithOptimisticLock({
      tenantId: principal.tenantId,
      id: input.id,
      expectedVersion: input.expectedVersion,
      status: degraded ? "DEGRADED" : "COMPLETED",
      payload_json: nextPayload,
      audit_checksum: auditChecksum,
    });

    if (!updated) {
      throw new DomainError(
        "VERSION_CONFLICT",
        `Optimistic lock conflict: expected version ${input.expectedVersion}.`,
        409,
      );
    }

    return {
      record: updated,
      event: buildCloudEvent({
        source: "/api/v2/rj_interview/r19-resume-grounded-question-bank",
        type: F05_EVENT_TYPE,
        subject: updated.id,
        tenantId: principal.tenantId,
        auditChecksum,
        data: updated.payload_json,
      }),
      replayed: false,
    };
  }

  async remove(principal: AuthenticatedPrincipal, id: string): Promise<void> {
    const deleted = await this.deps.repository.deleteById(principal.tenantId, id);
    if (!deleted) {
      throw new DomainError("NOT_FOUND", "Resume-grounded question bank not found.", 404);
    }
  }
}
