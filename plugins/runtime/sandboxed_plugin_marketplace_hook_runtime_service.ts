import crypto from "node:crypto";
import {
  buildCloudEvent,
  computeSha256Hex,
  DomainError,
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
  type CloudEventEnvelope,
  type CoreExecutionStatus,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import {
  buildPluginRuntimePayload,
  createPluginRuntimeSupabaseRepository,
  evaluateCapabilities,
} from "./sandboxed_plugin_marketplace_hook_runtime_adapter";
import {
  CreatePluginInstallSchema,
  DeletePluginInstallSchema,
  PLUGIN_EVENT_SOURCE,
  PLUGIN_EVENT_TYPE,
  PLUGIN_FEATURE_ID,
  UpdatePluginInstallSchema,
  type PluginRuntimePayload,
  type PluginRuntimeRow,
} from "./sandboxed_plugin_marketplace_hook_runtime_schema";

export interface PluginRuntimeContext {
  tenantId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface PluginRuntimeServiceDeps {
  repository?: CoreStateRepository<PluginRuntimePayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export class SandboxedPluginRuntimeService {
  readonly feature_id = PLUGIN_FEATURE_ID;
  readonly event_type = PLUGIN_EVENT_TYPE;

  private readonly repository: CoreStateRepository<PluginRuntimePayload>;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: PluginRuntimeServiceDeps = {}) {
    this.repository = deps.repository ?? createPluginRuntimeSupabaseRepository();
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string): void {
    const rate = this.rateLimiter.consume(tenantId, 1);
    if (!rate.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for plugin runtime.",
        429,
        { retryAfterSeconds: rate.retryAfterSeconds },
      );
    }
  }

  private makeEvent(
    row: PluginRuntimeRow,
    action: "INSTALLED" | "REPLAYED" | "UPDATED",
  ): CloudEventEnvelope<Record<string, unknown>> {
    return buildCloudEvent({
      source: PLUGIN_EVENT_SOURCE,
      type: this.event_type,
      subject: row.id,
      tenantId: row.tenant_id,
      auditChecksum: row.audit_checksum,
      data: {
        featureId: this.feature_id,
        action,
        pluginSlug: row.payload_json.pluginSlug,
        pluginVersion: row.payload_json.pluginVersion,
        sandboxMode: row.payload_json.sandboxMode,
        grantedCapabilities: row.payload_json.grantedCapabilities,
        signatureVerified: row.payload_json.signatureVerified,
        version: row.version,
      },
    });
  }

  async install(ctx: PluginRuntimeContext, rawInput: unknown): Promise<{
    data: PluginRuntimeRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
    replayed: boolean;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = CreatePluginInstallSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid plugin installation payload.", 400, {
        issues: parsed.error.issues,
      });
    }

    const idempotencyKey =
      ctx.idempotencyKey && ctx.idempotencyKey.trim().length > 0
        ? ctx.idempotencyKey.trim()
        : computeSha256Hex({
            tenantId: ctx.tenantId,
            featureId: this.feature_id,
            input: parsed.data,
          });

    const existing = await this.repository.findByIdempotencyKey(ctx.tenantId, idempotencyKey);
    if (existing) {
      return { data: existing, event: this.makeEvent(existing, "REPLAYED"), replayed: true };
    }

    const degraded =
      Boolean(parsed.data.simulateDegraded) || this.circuitBreaker.isOpen(ctx.tenantId);
    if (parsed.data.simulateDegraded) {
      this.circuitBreaker.recordFailure(ctx.tenantId);
    } else if (!degraded) {
      this.circuitBreaker.recordSuccess(ctx.tenantId);
    }

    const rawPayload = buildPluginRuntimePayload(parsed.data, ctx.tenantId, degraded);
    const failClosed = degraded || !rawPayload.signatureVerified;
    const status: CoreExecutionStatus = failClosed ? "DEGRADED" : "COMPLETED";
    const payload: PluginRuntimePayload = failClosed
      ? {
          ...rawPayload,
          enabled: false,
          degradedMode: true,
          sandboxMode: "DISABLED_SAFE_FALLBACK",
          grantedCapabilities: [],
        }
      : rawPayload;
    const id = crypto.randomUUID();
    const auditChecksum = computeSha256Hex({
      id,
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      idempotencyKey,
      status,
      payload,
    });

    const row = await this.repository.insert({
      id,
      tenant_id: ctx.tenantId,
      actor_id: ctx.actorId,
      idempotency_key: idempotencyKey,
      status,
      payload_json: payload,
      audit_checksum: auditChecksum,
    });

    await this.repository.recordUsage({
      tenant_id: ctx.tenantId,
      actor_id: ctx.actorId,
      feature_id: this.feature_id,
      resource_id: row.id,
      units_consumed: 1,
      event_type: this.event_type,
      audit_checksum: auditChecksum,
    });

    return { data: row, event: this.makeEvent(row, "INSTALLED"), replayed: false };
  }

  async list(tenantId: string, limit = 50): Promise<PluginRuntimeRow[]> {
    return this.repository.listByTenant(tenantId, Math.min(Math.max(1, limit), 100));
  }

  async getById(tenantId: string, id: string): Promise<PluginRuntimeRow> {
    const parsed = DeletePluginInstallSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid plugin installation ID.", 400);
    }
    const row = await this.repository.findById(tenantId, parsed.data.id);
    if (!row) {
      throw new DomainError("NOT_FOUND", `Plugin installation '${parsed.data.id}' not found.`, 404);
    }
    return row;
  }

  async update(ctx: PluginRuntimeContext, rawInput: unknown): Promise<{
    data: PluginRuntimeRow;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(ctx.tenantId);
    const parsed = UpdatePluginInstallSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid plugin update payload.", 400, {
        issues: parsed.error.issues,
      });
    }

    const existing = await this.repository.findById(ctx.tenantId, parsed.data.id);
    if (!existing) {
      throw new DomainError("NOT_FOUND", `Plugin installation '${parsed.data.id}' not found.`, 404);
    }
    if (existing.version !== parsed.data.expectedVersion) {
      throw new DomainError("VERSION_CONFLICT", "Optimistic lock version mismatch.", 409, {
        expectedVersion: parsed.data.expectedVersion,
        actualVersion: existing.version,
      });
    }

    const baseDegraded =
      parsed.data.simulateDegraded !== undefined
        ? parsed.data.simulateDegraded
        : existing.payload_json.degradedMode;
    const nextDegraded = baseDegraded || !existing.payload_json.signatureVerified;
    const nextStatus: CoreExecutionStatus = nextDegraded ? "DEGRADED" : "COMPLETED";
    const capEval = parsed.data.requestedCapabilities
      ? evaluateCapabilities(parsed.data.requestedCapabilities)
      : {
          granted: existing.payload_json.grantedCapabilities,
          denied: existing.payload_json.deniedCapabilities,
        };

    const updatedPayload: PluginRuntimePayload = {
      ...existing.payload_json,
      enabled: nextDegraded ? false : (parsed.data.enabled ?? existing.payload_json.enabled),
      sandboxMode: nextDegraded ? "DISABLED_SAFE_FALLBACK" : "ISOLATED_V8_CAPABILITY",
      grantedCapabilities: nextDegraded ? [] : capEval.granted,
      deniedCapabilities: capEval.denied,
      degradedMode: nextDegraded,
      reviewerNotes:
        parsed.data.reviewerNotes !== undefined
          ? parsed.data.reviewerNotes
          : existing.payload_json.reviewerNotes,
    };

    const auditChecksum = computeSha256Hex({
      id: existing.id,
      tenantId: ctx.tenantId,
      version: parsed.data.expectedVersion + 1,
      status: nextStatus,
      payload: updatedPayload,
    });

    const updated = await this.repository.updateWithOptimisticLock({
      tenantId: ctx.tenantId,
      id: existing.id,
      expectedVersion: parsed.data.expectedVersion,
      status: nextStatus,
      payload_json: updatedPayload,
      audit_checksum: auditChecksum,
    });
    if (!updated) {
      throw new DomainError("VERSION_CONFLICT", "Concurrent update conflict.", 409);
    }

    await this.repository.recordUsage({
      tenant_id: ctx.tenantId,
      actor_id: ctx.actorId,
      feature_id: this.feature_id,
      resource_id: updated.id,
      units_consumed: 1,
      event_type: this.event_type,
      audit_checksum: auditChecksum,
    });

    return { data: updated, event: this.makeEvent(updated, "UPDATED") };
  }

  async remove(tenantId: string, id: string): Promise<{ deleted: true; id: string }> {
    const parsed = DeletePluginInstallSchema.safeParse({ id });
    if (!parsed.success) {
      throw new DomainError("VALIDATION_ERROR", "Invalid plugin installation ID.", 400);
    }
    const deleted = await this.repository.deleteById(tenantId, parsed.data.id);
    if (!deleted) {
      throw new DomainError("NOT_FOUND", `Plugin installation '${parsed.data.id}' not found.`, 404);
    }
    return { deleted: true, id: parsed.data.id };
  }
}
