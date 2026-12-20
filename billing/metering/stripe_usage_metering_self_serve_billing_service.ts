import crypto from "node:crypto";
import {
  buildCloudEvent,
  computeSha256Hex,
  DomainError,
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
  type CoreExecutionStatus,
  type CoreStateRow,
} from "../../core/shared/production_kernel";
import {
  createLiveBillingEntitlementAdapter,
  type BillingEntitlementAdapter,
} from "./stripe_usage_metering_self_serve_billing_adapter";
import {
  BILLING_EVENT_SOURCE,
  BILLING_EVENT_TYPE,
  BILLING_FEATURE_ID,
  PLAN_TIER_POLICIES,
  type BillingCreateRequest,
  type BillingDeleteResponse,
  type BillingEntitlementPayload,
  type BillingMutationResponse,
  type BillingQuery,
  type BillingReadResponse,
  type BillingUpdateRequest,
  type EntitlementEvaluation,
  type PlanTier,
  type StripeWebhookVerificationResult,
  type SubscriptionStatus,
  type UsageEventInput,
  type WindowedUsageSummary,
} from "./stripe_usage_metering_self_serve_billing_schema";

export interface BillingActorContext {
  tenantId: string;
  actorId: string;
}

interface EntitlementCacheEntry {
  expiresAtMs: number;
  rowVersion: number;
  evaluation: EntitlementEvaluation;
}

export interface BillingServiceOptions {
  adapter?: BillingEntitlementAdapter;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
  entitlementCacheTtlMs?: number;
  now?: () => Date;
}

const DEFAULT_ENTITLEMENT_CACHE_TTL_MS = 30_000;
const DEGRADED_GRACE_FEATURES: ReadonlySet<string> = new Set([
  "core:interview_basic",
  "billing:self_serve",
]);

function defaultBillingWindow(now: Date): { start: string; end: string } {
  const start = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0),
  );
  const end = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0, 0),
  );
  return { start: start.toISOString(), end: end.toISOString() };
}

export function calculateWindowedUsageAndOverage(params: {
  planTier: PlanTier;
  events: readonly UsageEventInput[];
  billingWindowStart: string;
  billingWindowEnd: string;
  existingUsageByMetric?: Record<string, number>;
  existingRecordedEventIds?: readonly string[];
  nowIso: string;
}): WindowedUsageSummary {
  const policy = PLAN_TIER_POLICIES[params.planTier];
  const windowStartMs = Date.parse(params.billingWindowStart);
  const windowEndMs = Date.parse(params.billingWindowEnd);

  if (
    Number.isNaN(windowStartMs) ||
    Number.isNaN(windowEndMs) ||
    windowEndMs <= windowStartMs
  ) {
    throw new DomainError(
      "INVALID_BILLING_WINDOW",
      "billingWindowEnd must be strictly after billingWindowStart.",
      400,
    );
  }

  const usageByMetric: Record<string, number> = {
    ...(params.existingUsageByMetric ?? {}),
  };
  const seenEventIds = new Set<string>(params.existingRecordedEventIds ?? []);

  let newlyAppliedUnits = 0;
  let deduplicatedEventCount = 0;
  let outOfWindowEventCount = 0;

  for (const event of params.events) {
    if (seenEventIds.has(event.eventId)) {
      deduplicatedEventCount += 1;
      continue;
    }

    const occurredMs = Date.parse(event.occurredAt ?? params.nowIso);
    if (
      Number.isNaN(occurredMs) ||
      occurredMs < windowStartMs ||
      occurredMs >= windowEndMs
    ) {
      outOfWindowEventCount += 1;
      continue;
    }

    seenEventIds.add(event.eventId);
    usageByMetric[event.metricKey] =
      (usageByMetric[event.metricKey] ?? 0) + event.units;
    newlyAppliedUnits += event.units;
  }

  const windowedUsageUnits = Object.values(usageByMetric).reduce(
    (sum, value) => sum + value,
    0,
  );
  const overageUnits = Math.max(0, windowedUsageUnits - policy.includedUnits);
  const overageChargeCents = Math.round(
    overageUnits * policy.overageUnitRateCents,
  );
  const estimatedInvoiceTotalCents =
    policy.monthlyBasePriceCents + overageChargeCents;

  return {
    billingWindowStart: params.billingWindowStart,
    billingWindowEnd: params.billingWindowEnd,
    includedUnits: policy.includedUnits,
    windowedUsageUnits,
    newlyAppliedUnits,
    deduplicatedEventCount,
    outOfWindowEventCount,
    overageUnits,
    overageChargeCents,
    monthlyBasePriceCents: policy.monthlyBasePriceCents,
    estimatedInvoiceTotalCents,
    usageByMetric,
    recordedEventIds: Array.from(seenEventIds).slice(-500),
  };
}

export class StripeUsageMeteringSelfServeBillingService {
  private readonly adapter: BillingEntitlementAdapter;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;
  private readonly entitlementCacheTtlMs: number;
  private readonly now: () => Date;
  private readonly entitlementCache = new Map<string, EntitlementCacheEntry>();

  constructor(options: BillingServiceOptions = {}) {
    this.adapter = options.adapter ?? createLiveBillingEntitlementAdapter();
    this.circuitBreaker = options.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = options.rateLimiter ?? new TenantTokenBucketLimiter();
    this.entitlementCacheTtlMs =
      options.entitlementCacheTtlMs ?? DEFAULT_ENTITLEMENT_CACHE_TTL_MS;
    this.now = options.now ?? (() => new Date());
  }

  private enforceRateLimit(tenantId: string): void {
    const decision = this.rateLimiter.consume(tenantId, 1, this.now().getTime());
    if (!decision.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for billing metering API.",
        429,
        {
          remaining: decision.remaining,
          retryAfterSeconds: decision.retryAfterSeconds,
        },
      );
    }
  }

  private getCacheKey(tenantId: string, recordId: string, featureKey: string): string {
    return `${tenantId}::${recordId}::${featureKey}`;
  }

  private invalidateTenantCache(tenantId: string): void {
    const prefix = `${tenantId}::`;
    for (const key of this.entitlementCache.keys()) {
      if (key.startsWith(prefix)) {
        this.entitlementCache.delete(key);
      }
    }
  }

  evaluateEntitlement(params: {
    tenantId: string;
    recordId: string;
    rowVersion: number;
    planTier: PlanTier;
    subscriptionStatus: SubscriptionStatus;
    windowedUsageUnits: number;
    featureKey: string;
    degradedMode: boolean;
  }): EntitlementEvaluation {
    const startedAt = performance.now();
    const nowMs = this.now().getTime();
    const cacheKey = this.getCacheKey(
      params.tenantId,
      params.recordId,
      params.featureKey,
    );

    if (!params.degradedMode) {
      const cached = this.entitlementCache.get(cacheKey);
      if (
        cached &&
        cached.expiresAtMs > nowMs &&
        cached.rowVersion === params.rowVersion
      ) {
        return {
          ...cached.evaluation,
          cacheHit: true,
          evaluationLatencyMs: Number((performance.now() - startedAt).toFixed(3)),
          evaluatedAt: new Date(nowMs).toISOString(),
        };
      }
    }

    const policy = PLAN_TIER_POLICIES[params.planTier];
    const remainingIncludedUnits = Math.max(
      0,
      policy.includedUnits - params.windowedUsageUnits,
    );
    const overageActive = params.windowedUsageUnits > policy.includedUnits;

    let allowed = false;
    let reason = "Feature not included in active plan tier.";

    if (params.degradedMode) {
      allowed = DEGRADED_GRACE_FEATURES.has(params.featureKey);
      reason = allowed
        ? "Degraded fallback grace mode: core feature temporarily allowed."
        : "Degraded fallback mode: non-core feature blocked until billing recovers.";
    } else if (params.subscriptionStatus === "canceled") {
      allowed = false;
      reason = "Subscription is canceled; entitlement denied.";
    } else if (!policy.entitledFeatures.includes(params.featureKey)) {
      allowed = false;
      reason = `Feature '${params.featureKey}' requires a higher plan than ${params.planTier}.`;
    } else if (policy.hardCapEnabled && overageActive) {
      allowed = false;
      reason = `Plan ${params.planTier} hard quota cap (${policy.includedUnits} units) exceeded.`;
    } else {
      allowed = true;
      reason = overageActive
        ? `Entitled under ${params.planTier} with active metered overage.`
        : `Entitled under ${params.planTier} within included quota.`;
    }

    const evaluation: EntitlementEvaluation = {
      featureKey: params.featureKey,
      planTier: params.planTier,
      allowed,
      cacheHit: false,
      evaluationLatencyMs: Number((performance.now() - startedAt).toFixed(3)),
      remainingIncludedUnits,
      overageActive,
      degradedFallback: params.degradedMode,
      reason,
      evaluatedAt: new Date(nowMs).toISOString(),
    };

    if (!params.degradedMode) {
      this.entitlementCache.set(cacheKey, {
        expiresAtMs: nowMs + this.entitlementCacheTtlMs,
        rowVersion: params.rowVersion,
        evaluation,
      });
    }

    return evaluation;
  }

  async listOrGet(
    ctx: BillingActorContext,
    query: BillingQuery,
  ): Promise<BillingReadResponse> {
    this.enforceRateLimit(ctx.tenantId);

    const nowMs = this.now().getTime();
    const isDegraded =
      Boolean(query.simulateDegraded) ||
      this.circuitBreaker.isOpen(ctx.tenantId, nowMs);

    let items: CoreStateRow<BillingEntitlementPayload>[] = [];
    let totalLedgerUnits = 0;

    try {
      if (query.id) {
        const found = await this.adapter.repository.findById(
          ctx.tenantId,
          query.id,
        );
        if (!found) {
          throw new DomainError(
            "BILLING_RECORD_NOT_FOUND",
            `Billing entitlement record '${query.id}' was not found.`,
            404,
          );
        }
        items = [found];
      } else {
        items = await this.adapter.repository.listByTenant(
          ctx.tenantId,
          query.limit,
        );
      }

      totalLedgerUnits = await this.adapter.repository.getTotalConsumedUnits(
        ctx.tenantId,
        BILLING_FEATURE_ID,
      );
      if (!query.simulateDegraded) {
        this.circuitBreaker.recordSuccess(ctx.tenantId);
      }
    } catch (error) {
      if (error instanceof DomainError && error.status < 500) {
        throw error;
      }
      this.circuitBreaker.recordFailure(ctx.tenantId, nowMs);
      if (query.evaluateFeature) {
        const fallbackEvaluation = this.evaluateEntitlement({
          tenantId: ctx.tenantId,
          recordId: query.id ?? "degraded-fallback",
          rowVersion: 0,
          planTier: "FREE",
          subscriptionStatus: "degraded_grace",
          windowedUsageUnits: 0,
          featureKey: query.evaluateFeature,
          degradedMode: true,
        });
        return {
          featureId: BILLING_FEATURE_ID,
          items: [],
          totalLedgerUnits: 0,
          entitlement: fallbackEvaluation,
        };
      }
      throw error;
    }

    let entitlement: EntitlementEvaluation | null = null;
    if (query.evaluateFeature && items.length > 0) {
      const target = items[0];
      entitlement = this.evaluateEntitlement({
        tenantId: ctx.tenantId,
        recordId: target.id,
        rowVersion: target.version,
        planTier: target.payload_json.planTier,
        subscriptionStatus: target.payload_json.subscriptionStatus,
        windowedUsageUnits: target.payload_json.windowedUsageUnits,
        featureKey: query.evaluateFeature,
        degradedMode: isDegraded || target.payload_json.degradedMode,
      });
    }

    return {
      featureId: BILLING_FEATURE_ID,
      items,
      totalLedgerUnits,
      entitlement,
    };
  }

  async create(
    ctx: BillingActorContext,
    input: BillingCreateRequest,
    rawIdempotencyKey: string | null,
  ): Promise<BillingMutationResponse> {
    this.enforceRateLimit(ctx.tenantId);

    const nowDate = this.now();
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();

    const idempotencyKey =
      rawIdempotencyKey && rawIdempotencyKey.trim().length > 0
        ? rawIdempotencyKey.trim().slice(0, 128)
        : `auto-${crypto.randomUUID()}`;

    const existing = await this.adapter.repository.findByIdempotencyKey(
      ctx.tenantId,
      idempotencyKey,
    );
    if (existing) {
      const replayEvent = buildCloudEvent({
        source: BILLING_EVENT_SOURCE,
        type: BILLING_EVENT_TYPE,
        subject: existing.id,
        tenantId: ctx.tenantId,
        auditChecksum: existing.audit_checksum,
        data: existing.payload_json,
      });
      return {
        featureId: BILLING_FEATURE_ID,
        idempotentReplay: true,
        status: existing.status,
        record: existing,
        entitlement: existing.payload_json.lastEntitlementCheck,
        webhookVerification: existing.payload_json.lastWebhookVerification,
        cloudEvent: replayEvent,
      };
    }

    let webhookVerification: StripeWebhookVerificationResult | null = null;
    if (input.stripeWebhook) {
      webhookVerification = this.adapter.verifyStripeWebhook(
        input.stripeWebhook,
        nowMs,
      );
      if (!webhookVerification.verified) {
        throw new DomainError(
          "STRIPE_WEBHOOK_INVALID_SIGNATURE",
          webhookVerification.reason,
          401,
          { payloadSha256: webhookVerification.payloadSha256 },
        );
      }
    }

    const circuitOpen = this.circuitBreaker.isOpen(ctx.tenantId, nowMs);
    const degradedMode = input.simulateDegraded || circuitOpen;
    const degradedReason = input.simulateDegraded
      ? "Simulated degraded billing mode requested."
      : circuitOpen
        ? "Tenant billing circuit breaker is open; serving degraded grace policy."
        : null;

    const defaultWindow = defaultBillingWindow(nowDate);
    const billingWindowStart = input.billingWindowStart ?? defaultWindow.start;
    const billingWindowEnd = input.billingWindowEnd ?? defaultWindow.end;

    const usageSummary = calculateWindowedUsageAndOverage({
      planTier: input.planTier,
      events: input.usageEvents,
      billingWindowStart,
      billingWindowEnd,
      nowIso,
    });

    const recordId = crypto.randomUUID();
    const effectiveStatus: SubscriptionStatus = degradedMode
      ? "degraded_grace"
      : input.subscriptionStatus;
    const executionStatus: CoreExecutionStatus = degradedMode
      ? "DEGRADED"
      : "COMPLETED";

    const entitlement = input.requestedFeature
      ? this.evaluateEntitlement({
          tenantId: ctx.tenantId,
          recordId,
          rowVersion: 1,
          planTier: input.planTier,
          subscriptionStatus: effectiveStatus,
          windowedUsageUnits: usageSummary.windowedUsageUnits,
          featureKey: input.requestedFeature,
          degradedMode,
        })
      : null;

    const policy = PLAN_TIER_POLICIES[input.planTier];
    const payload: BillingEntitlementPayload = {
      featureId: BILLING_FEATURE_ID,
      action: input.action,
      planTier: input.planTier,
      subscriptionStatus: effectiveStatus,
      stripeCustomerId:
        input.stripeCustomerId ??
        `cus_${computeSha256Hex(ctx.tenantId).slice(0, 14)}`,
      stripeSubscriptionId: input.stripeSubscriptionId ?? null,
      billingWindowStart: usageSummary.billingWindowStart,
      billingWindowEnd: usageSummary.billingWindowEnd,
      includedUnits: usageSummary.includedUnits,
      windowedUsageUnits: usageSummary.windowedUsageUnits,
      overageUnits: usageSummary.overageUnits,
      overageChargeCents: usageSummary.overageChargeCents,
      monthlyBasePriceCents: usageSummary.monthlyBasePriceCents,
      estimatedInvoiceTotalCents: usageSummary.estimatedInvoiceTotalCents,
      usageByMetric: usageSummary.usageByMetric,
      entitledFeatures: [...policy.entitledFeatures],
      lastEntitlementCheck: entitlement,
      lastWebhookVerification: webhookVerification,
      degradedMode,
      degradedReason,
      recordedEventIds: usageSummary.recordedEventIds,
      metadata: input.metadata,
    };

    const auditChecksum = computeSha256Hex({
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      recordId,
      idempotencyKey,
      payload,
    });

    let inserted: CoreStateRow<BillingEntitlementPayload>;
    try {
      inserted = await this.adapter.repository.insert({
        id: recordId,
        tenant_id: ctx.tenantId,
        actor_id: ctx.actorId,
        idempotency_key: idempotencyKey,
        status: executionStatus,
        payload_json: payload,
        audit_checksum: auditChecksum,
      });

      const ledgerUnits = Math.max(1, usageSummary.newlyAppliedUnits);
      await this.adapter.repository.recordUsage({
        tenant_id: ctx.tenantId,
        actor_id: ctx.actorId,
        feature_id: BILLING_FEATURE_ID,
        resource_id: inserted.id,
        units_consumed: ledgerUnits,
        event_type: BILLING_EVENT_TYPE,
        audit_checksum: auditChecksum,
      });

      if (!degradedMode) {
        this.circuitBreaker.recordSuccess(ctx.tenantId);
      }
    } catch (error) {
      this.circuitBreaker.recordFailure(ctx.tenantId, nowMs);
      throw error;
    }

    this.invalidateTenantCache(ctx.tenantId);

    const cloudEvent = buildCloudEvent({
      source: BILLING_EVENT_SOURCE,
      type: BILLING_EVENT_TYPE,
      subject: inserted.id,
      tenantId: ctx.tenantId,
      auditChecksum,
      data: payload,
    });

    return {
      featureId: BILLING_FEATURE_ID,
      idempotentReplay: false,
      status: inserted.status,
      record: inserted,
      entitlement,
      webhookVerification,
      cloudEvent,
    };
  }

  async update(
    ctx: BillingActorContext,
    input: BillingUpdateRequest,
  ): Promise<BillingMutationResponse> {
    this.enforceRateLimit(ctx.tenantId);

    const nowDate = this.now();
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();

    const existing = await this.adapter.repository.findById(
      ctx.tenantId,
      input.id,
    );
    if (!existing) {
      throw new DomainError(
        "BILLING_RECORD_NOT_FOUND",
        `Billing entitlement record '${input.id}' was not found.`,
        404,
      );
    }

    let webhookVerification: StripeWebhookVerificationResult | null =
      existing.payload_json.lastWebhookVerification;
    if (input.stripeWebhook) {
      webhookVerification = this.adapter.verifyStripeWebhook(
        input.stripeWebhook,
        nowMs,
      );
      if (!webhookVerification.verified) {
        throw new DomainError(
          "STRIPE_WEBHOOK_INVALID_SIGNATURE",
          webhookVerification.reason,
          401,
          { payloadSha256: webhookVerification.payloadSha256 },
        );
      }
    }

    const circuitOpen = this.circuitBreaker.isOpen(ctx.tenantId, nowMs);
    const degradedMode = input.simulateDegraded || circuitOpen;
    const degradedReason = input.simulateDegraded
      ? "Simulated degraded billing mode requested."
      : circuitOpen
        ? "Tenant billing circuit breaker is open; serving degraded grace policy."
        : null;

    const nextPlanTier = input.planTier ?? existing.payload_json.planTier;
    const nextWindowStart =
      input.billingWindowStart ?? existing.payload_json.billingWindowStart;
    const nextWindowEnd =
      input.billingWindowEnd ?? existing.payload_json.billingWindowEnd;

    const usageSummary = calculateWindowedUsageAndOverage({
      planTier: nextPlanTier,
      events: input.usageEvents,
      billingWindowStart: nextWindowStart,
      billingWindowEnd: nextWindowEnd,
      existingUsageByMetric: existing.payload_json.usageByMetric,
      existingRecordedEventIds: existing.payload_json.recordedEventIds,
      nowIso,
    });

    const nextSubscriptionStatus: SubscriptionStatus = degradedMode
      ? "degraded_grace"
      : (input.subscriptionStatus ?? existing.payload_json.subscriptionStatus);

    const executionStatus: CoreExecutionStatus = degradedMode
      ? "DEGRADED"
      : "COMPLETED";

    const nextVersion = input.expectedVersion + 1;
    const entitlement = input.requestedFeature
      ? this.evaluateEntitlement({
          tenantId: ctx.tenantId,
          recordId: existing.id,
          rowVersion: nextVersion,
          planTier: nextPlanTier,
          subscriptionStatus: nextSubscriptionStatus,
          windowedUsageUnits: usageSummary.windowedUsageUnits,
          featureKey: input.requestedFeature,
          degradedMode,
        })
      : existing.payload_json.lastEntitlementCheck;

    const policy = PLAN_TIER_POLICIES[nextPlanTier];
    const nextPayload: BillingEntitlementPayload = {
      ...existing.payload_json,
      action:
        input.planTier && input.planTier !== existing.payload_json.planTier
          ? "change_plan"
          : input.usageEvents.length > 0
            ? "record_usage"
            : existing.payload_json.action,
      planTier: nextPlanTier,
      subscriptionStatus: nextSubscriptionStatus,
      stripeCustomerId:
        input.stripeCustomerId ?? existing.payload_json.stripeCustomerId,
      stripeSubscriptionId:
        input.stripeSubscriptionId !== undefined
          ? input.stripeSubscriptionId
          : existing.payload_json.stripeSubscriptionId,
      billingWindowStart: usageSummary.billingWindowStart,
      billingWindowEnd: usageSummary.billingWindowEnd,
      includedUnits: usageSummary.includedUnits,
      windowedUsageUnits: usageSummary.windowedUsageUnits,
      overageUnits: usageSummary.overageUnits,
      overageChargeCents: usageSummary.overageChargeCents,
      monthlyBasePriceCents: usageSummary.monthlyBasePriceCents,
      estimatedInvoiceTotalCents: usageSummary.estimatedInvoiceTotalCents,
      usageByMetric: usageSummary.usageByMetric,
      entitledFeatures: [...policy.entitledFeatures],
      lastEntitlementCheck: entitlement,
      lastWebhookVerification: webhookVerification,
      degradedMode,
      degradedReason,
      recordedEventIds: usageSummary.recordedEventIds,
      metadata:
        input.metadata !== undefined
          ? { ...existing.payload_json.metadata, ...input.metadata }
          : existing.payload_json.metadata,
    };

    const auditChecksum = computeSha256Hex({
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      recordId: existing.id,
      expectedVersion: input.expectedVersion,
      payload: nextPayload,
    });

    const updated = await this.adapter.repository.updateWithOptimisticLock({
      tenantId: ctx.tenantId,
      id: existing.id,
      expectedVersion: input.expectedVersion,
      status: executionStatus,
      payload_json: nextPayload,
      audit_checksum: auditChecksum,
    });

    if (!updated) {
      throw new DomainError(
        "OPTIMISTIC_LOCK_CONFLICT",
        `Version conflict updating billing record '${existing.id}': expected version ${input.expectedVersion}.`,
        409,
        {
          id: existing.id,
          expectedVersion: input.expectedVersion,
          currentVersion: existing.version,
        },
      );
    }

    const ledgerUnits = Math.max(1, usageSummary.newlyAppliedUnits);
    await this.adapter.repository.recordUsage({
      tenant_id: ctx.tenantId,
      actor_id: ctx.actorId,
      feature_id: BILLING_FEATURE_ID,
      resource_id: updated.id,
      units_consumed: ledgerUnits,
      event_type: BILLING_EVENT_TYPE,
      audit_checksum: auditChecksum,
    });

    this.invalidateTenantCache(ctx.tenantId);

    const cloudEvent = buildCloudEvent({
      source: BILLING_EVENT_SOURCE,
      type: BILLING_EVENT_TYPE,
      subject: updated.id,
      tenantId: ctx.tenantId,
      auditChecksum,
      data: nextPayload,
    });

    return {
      featureId: BILLING_FEATURE_ID,
      idempotentReplay: false,
      status: updated.status,
      record: updated,
      entitlement,
      webhookVerification,
      cloudEvent,
    };
  }

  async remove(
    ctx: BillingActorContext,
    id: string,
  ): Promise<BillingDeleteResponse> {
    this.enforceRateLimit(ctx.tenantId);

    const deleted = await this.adapter.repository.deleteById(ctx.tenantId, id);
    if (!deleted) {
      throw new DomainError(
        "BILLING_RECORD_NOT_FOUND",
        `Billing entitlement record '${id}' was not found.`,
        404,
      );
    }

    this.invalidateTenantCache(ctx.tenantId);

    const auditChecksum = computeSha256Hex({
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      id,
      deleted: true,
    });

    const cloudEvent = buildCloudEvent({
      source: BILLING_EVENT_SOURCE,
      type: BILLING_EVENT_TYPE,
      subject: id,
      tenantId: ctx.tenantId,
      auditChecksum,
      data: { id, deleted: true as const },
    });

    return {
      featureId: BILLING_FEATURE_ID,
      deleted: true,
      id,
      cloudEvent,
    };
  }
}

export function createStripeUsageMeteringSelfServeBillingService(
  options: BillingServiceOptions = {},
): StripeUsageMeteringSelfServeBillingService {
  return new StripeUsageMeteringSelfServeBillingService(options);
}
