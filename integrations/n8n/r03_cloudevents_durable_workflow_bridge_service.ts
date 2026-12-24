import crypto from "node:crypto";
import { z } from "zod";
import {
  buildCloudEvent,
  DomainError,
  TenantCircuitBreaker,
  type CloudEventEnvelope,
  type CoreStateRepository,
  type CoreStateRow,
} from "../../core/shared/production_kernel";
import {
  buildDurableOutboxRecord,
  computeOutboxTransition,
  createWorkflowBridgeSupabaseRepository,
} from "./r03_cloudevents_durable_workflow_bridge_adapter";
import {
  CreateWorkflowBridgeSchema,
  DeleteWorkflowBridgeSchema,
  UpdateWorkflowBridgeSchema,
  WORKFLOW_BRIDGE_EVENT_TYPE,
  WORKFLOW_BRIDGE_FEATURE_ID,
  WORKFLOW_BRIDGE_SOURCE,
  type CreateWorkflowBridgeInput,
  type CreateWorkflowBridgeRawInput,
  type DeleteWorkflowBridgeInput,
  type UpdateWorkflowBridgeInput,
  type UpdateWorkflowBridgeRawInput,
  type WorkflowBridgeOutboxPayload,
} from "./r03_cloudevents_durable_workflow_bridge_schema";

const UuidSchema = z.string().uuid("id must be a valid UUID.");

export interface R03CloudEventsBridgeServiceDeps {
  repository?: CoreStateRepository<WorkflowBridgeOutboxPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  env?: Record<string, string | undefined>;
}

export interface EnqueueWorkflowBridgeParams {
  tenantId: string;
  actorId: string;
  idempotencyKey: string;
  input: CreateWorkflowBridgeRawInput | CreateWorkflowBridgeInput;
}

export interface EnqueueWorkflowBridgeResult {
  data: CoreStateRow<WorkflowBridgeOutboxPayload>;
  event: CloudEventEnvelope<Record<string, unknown>>;
  replayed: boolean;
}

export interface ListWorkflowBridgeParams {
  tenantId: string;
  limit?: number;
}

export interface ListWorkflowBridgeResult {
  data: CoreStateRow<WorkflowBridgeOutboxPayload>[];
  count: number;
}

export interface GetWorkflowBridgeParams {
  tenantId: string;
  id: string;
}

export interface AdvanceWorkflowBridgeParams {
  tenantId: string;
  actorId: string;
  input: UpdateWorkflowBridgeRawInput | UpdateWorkflowBridgeInput;
}

export interface AdvanceWorkflowBridgeResult {
  data: CoreStateRow<WorkflowBridgeOutboxPayload>;
  event: CloudEventEnvelope<Record<string, unknown>>;
}

export interface RemoveWorkflowBridgeParams {
  tenantId: string;
  actorId: string;
  input: DeleteWorkflowBridgeInput | { id: string };
}

export interface RemoveWorkflowBridgeResult {
  deleted: true;
  id: string;
}

export class R03CloudEventsBridgeService {
  readonly feature_id = WORKFLOW_BRIDGE_FEATURE_ID;
  readonly event_type = WORKFLOW_BRIDGE_EVENT_TYPE;

  private readonly repository: CoreStateRepository<WorkflowBridgeOutboxPayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly env: Record<string, string | undefined>;

  constructor(deps: R03CloudEventsBridgeServiceDeps = {}) {
    this.repository =
      deps.repository ?? createWorkflowBridgeSupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.env = deps.env ?? process.env;
  }

  private buildBridgeLifecycleEvent(
    row: CoreStateRow<WorkflowBridgeOutboxPayload>,
    operation: "ENQUEUED" | "REPLAYED" | "ADVANCED",
  ): CloudEventEnvelope<Record<string, unknown>> {
    return buildCloudEvent<Record<string, unknown>>({
      source: WORKFLOW_BRIDGE_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        feature_id: this.feature_id,
        operation,
        workflowKey: row.payload_json.workflowKey,
        eventType: row.payload_json.eventType,
        outboxState: row.payload_json.outboxState,
        status: row.status,
        version: row.version,
        attemptCount: row.payload_json.attemptCount,
        maxAttempts: row.payload_json.maxAttempts,
        enqueueLatencyMs: row.payload_json.enqueueLatencyMs,
        signed: row.payload_json.signature.signed,
      },
    });
  }

  async enqueueEvent(
    params: EnqueueWorkflowBridgeParams,
  ): Promise<EnqueueWorkflowBridgeResult> {
    const parsed = CreateWorkflowBridgeSchema.safeParse(params.input);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid CloudEvents workflow bridge payload.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const existing = await this.repository.findByIdempotencyKey(
      params.tenantId,
      params.idempotencyKey,
    );
    if (existing) {
      return {
        data: existing,
        event: this.buildBridgeLifecycleEvent(existing, "REPLAYED"),
        replayed: true,
      };
    }

    const simulatedDegraded = Boolean(parsed.data.simulateDegraded);
    if (simulatedDegraded) {
      this.circuitBreaker.recordFailure(params.tenantId);
    }
    const degraded =
      simulatedDegraded || this.circuitBreaker.isOpen(params.tenantId);

    const recordId = crypto.randomUUID();
    const built = buildDurableOutboxRecord({
      recordId,
      tenantId: params.tenantId,
      actorId: params.actorId,
      idempotencyKey: params.idempotencyKey,
      input: parsed.data,
      degraded,
      env: this.env,
    });

    const inserted = await this.repository.insert({
      id: recordId,
      tenant_id: params.tenantId,
      actor_id: params.actorId,
      idempotency_key: params.idempotencyKey,
      status: built.status,
      payload_json: built.payload,
      audit_checksum: built.auditChecksum,
    });

    if (!degraded) {
      this.circuitBreaker.recordSuccess(params.tenantId);
    }

    await this.repository.recordUsage({
      tenant_id: params.tenantId,
      actor_id: params.actorId,
      feature_id: this.feature_id,
      resource_id: inserted.id,
      units_consumed: 1,
      event_type: this.event_type,
      audit_checksum: inserted.audit_checksum,
    });

    return {
      data: inserted,
      event: this.buildBridgeLifecycleEvent(inserted, "ENQUEUED"),
      replayed: false,
    };
  }

  async list(
    params: ListWorkflowBridgeParams,
  ): Promise<ListWorkflowBridgeResult> {
    const limit =
      typeof params.limit === "number" && Number.isFinite(params.limit)
        ? Math.min(Math.max(1, Math.trunc(params.limit)), 100)
        : 50;

    const data = await this.repository.listByTenant(params.tenantId, limit);
    return {
      data,
      count: data.length,
    };
  }

  async getById(
    params: GetWorkflowBridgeParams,
  ): Promise<CoreStateRow<WorkflowBridgeOutboxPayload>> {
    const idCheck = UuidSchema.safeParse(params.id);
    if (!idCheck.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "id must be a valid UUID.",
        400,
        { issues: idCheck.error.issues },
      );
    }

    const row = await this.repository.findById(params.tenantId, idCheck.data);
    if (!row) {
      throw new DomainError(
        "NOT_FOUND",
        `Workflow bridge outbox record '${idCheck.data}' was not found.`,
        404,
      );
    }

    return row;
  }

  async advanceOutbox(
    params: AdvanceWorkflowBridgeParams,
  ): Promise<AdvanceWorkflowBridgeResult> {
    const parsed = UpdateWorkflowBridgeSchema.safeParse(params.input);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid workflow bridge outbox transition payload.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const existing = await this.repository.findById(
      params.tenantId,
      parsed.data.id,
    );
    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        `Workflow bridge outbox record '${parsed.data.id}' was not found.`,
        404,
      );
    }

    if (existing.version !== parsed.data.expectedVersion) {
      throw new DomainError(
        "VERSION_CONFLICT",
        `Optimistic lock conflict: expected version ${parsed.data.expectedVersion}, found ${existing.version}.`,
        409,
        {
          expectedVersion: parsed.data.expectedVersion,
          actualVersion: existing.version,
        },
      );
    }

    const simulatedDegraded = Boolean(parsed.data.simulateDegraded);
    if (simulatedDegraded && parsed.data.action !== "RESOLVE") {
      this.circuitBreaker.recordFailure(params.tenantId);
    }

    const degraded =
      parsed.data.action === "RESOLVE"
        ? false
        : simulatedDegraded || this.circuitBreaker.isOpen(params.tenantId);

    const transition = computeOutboxTransition({
      recordId: existing.id,
      tenantId: params.tenantId,
      actorId: params.actorId,
      current: existing.payload_json,
      action: parsed.data.action,
      degraded,
      reviewerNotes: parsed.data.reviewerNotes,
    });

    const updated = await this.repository.updateWithOptimisticLock({
      tenantId: params.tenantId,
      id: existing.id,
      expectedVersion: parsed.data.expectedVersion,
      status: transition.status,
      payload_json: transition.payload,
      audit_checksum: transition.auditChecksum,
    });

    if (!updated) {
      throw new DomainError(
        "VERSION_CONFLICT",
        `Optimistic lock failed while updating outbox record '${existing.id}'.`,
        409,
      );
    }

    if (!degraded && transition.status === "COMPLETED") {
      this.circuitBreaker.recordSuccess(params.tenantId);
    }

    await this.repository.recordUsage({
      tenant_id: params.tenantId,
      actor_id: params.actorId,
      feature_id: this.feature_id,
      resource_id: updated.id,
      units_consumed: 1,
      event_type: this.event_type,
      audit_checksum: updated.audit_checksum,
    });

    return {
      data: updated,
      event: this.buildBridgeLifecycleEvent(updated, "ADVANCED"),
    };
  }

  async remove(
    params: RemoveWorkflowBridgeParams,
  ): Promise<RemoveWorkflowBridgeResult> {
    const parsed = DeleteWorkflowBridgeSchema.safeParse(params.input);
    if (!parsed.success) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid delete payload for workflow bridge outbox record.",
        400,
        { issues: parsed.error.issues },
      );
    }

    const deleted = await this.repository.deleteById(
      params.tenantId,
      parsed.data.id,
    );
    if (!deleted) {
      throw new DomainError(
        "NOT_FOUND",
        `Workflow bridge outbox record '${parsed.data.id}' was not found.`,
        404,
      );
    }

    return {
      deleted: true,
      id: parsed.data.id,
    };
  }
}
