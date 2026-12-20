import { z } from "zod";
import type {
  CloudEventEnvelope,
  CoreExecutionStatus,
  CoreStateRow,
} from "../../core/shared/production_kernel";

export const BILLING_FEATURE_ID = "R04-F20" as const;
export const BILLING_EVENT_TYPE =
  "com.vitatalent.r04.stripe_usage_metering_self_serve_billing.v1" as const;
export const BILLING_TABLE_NAME = "rj_interview_billing_entitlements_f20" as const;
export const BILLING_EVENT_SOURCE =
  "/api/v2/rj_interview/stripe-usage-metering-self-serve-billing" as const;

export const PlanTierSchema = z.enum(["FREE", "PRO", "ENTERPRISE"]);
export type PlanTier = z.infer<typeof PlanTierSchema>;

export const SubscriptionStatusSchema = z.enum([
  "active",
  "trialing",
  "past_due",
  "canceled",
  "degraded_grace",
]);
export type SubscriptionStatus = z.infer<typeof SubscriptionStatusSchema>;

export const BillingActionSchema = z.enum([
  "provision_subscription",
  "record_usage",
  "evaluate_entitlement",
  "verify_stripe_webhook",
  "change_plan",
]);
export type BillingAction = z.infer<typeof BillingActionSchema>;

export interface PlanTierPolicy {
  tier: PlanTier;
  includedUnits: number;
  overageUnitRateCents: number;
  monthlyBasePriceCents: number;
  hardCapEnabled: boolean;
  maxSeats: number;
  entitledFeatures: readonly string[];
}

export const PLAN_TIER_POLICIES: Record<PlanTier, PlanTierPolicy> = {
  FREE: {
    tier: "FREE",
    includedUnits: 500,
    overageUnitRateCents: 0,
    monthlyBasePriceCents: 0,
    hardCapEnabled: true,
    maxSeats: 2,
    entitledFeatures: ["core:interview_basic", "billing:self_serve"],
  },
  PRO: {
    tier: "PRO",
    includedUnits: 25_000,
    overageUnitRateCents: 2,
    monthlyBasePriceCents: 4_900,
    hardCapEnabled: false,
    maxSeats: 25,
    entitledFeatures: [
      "core:interview_basic",
      "core:ai_rubric",
      "core:recording_export",
      "billing:self_serve",
      "billing:overage_metering",
    ],
  },
  ENTERPRISE: {
    tier: "ENTERPRISE",
    includedUnits: 250_000,
    overageUnitRateCents: 1,
    monthlyBasePriceCents: 29_900,
    hardCapEnabled: false,
    maxSeats: 500,
    entitledFeatures: [
      "core:interview_basic",
      "core:ai_rubric",
      "core:recording_export",
      "core:sso_rbac",
      "core:audit_export",
      "billing:self_serve",
      "billing:overage_metering",
      "billing:dedicated_sla",
    ],
  },
};

export const UsageEventInputSchema = z.object({
  eventId: z.string().trim().min(1).max(128),
  metricKey: z.string().trim().min(1).max(64),
  units: z.number().finite().positive().max(1_000_000),
  occurredAt: z.string().datetime().optional(),
});
export type UsageEventInput = z.infer<typeof UsageEventInputSchema>;

export const StripeWebhookInputSchema = z.object({
  rawPayload: z.string().min(2).max(65_536),
  signatureHeader: z.string().trim().min(8).max(1024),
  toleranceSeconds: z.number().int().min(1).max(3600).default(300),
});
export type StripeWebhookInput = z.infer<typeof StripeWebhookInputSchema>;

export const BillingCreateRequestSchema = z.object({
  action: BillingActionSchema.default("provision_subscription"),
  planTier: PlanTierSchema.default("FREE"),
  subscriptionStatus: SubscriptionStatusSchema.default("active"),
  stripeCustomerId: z.string().trim().min(3).max(128).optional(),
  stripeSubscriptionId: z.string().trim().min(3).max(128).nullable().optional(),
  billingWindowStart: z.string().datetime().optional(),
  billingWindowEnd: z.string().datetime().optional(),
  usageEvents: z.array(UsageEventInputSchema).max(200).default([]),
  requestedFeature: z.string().trim().min(1).max(64).optional(),
  stripeWebhook: StripeWebhookInputSchema.optional(),
  simulateDegraded: z.boolean().default(false),
  metadata: z.record(z.string(), z.unknown()).default({}),
});
export type BillingCreateRequest = z.infer<typeof BillingCreateRequestSchema>;

export const BillingUpdateRequestSchema = z.object({
  id: z.string().trim().min(1).max(128),
  expectedVersion: z.number().int().positive(),
  planTier: PlanTierSchema.optional(),
  subscriptionStatus: SubscriptionStatusSchema.optional(),
  stripeCustomerId: z.string().trim().min(3).max(128).optional(),
  stripeSubscriptionId: z.string().trim().min(3).max(128).nullable().optional(),
  billingWindowStart: z.string().datetime().optional(),
  billingWindowEnd: z.string().datetime().optional(),
  usageEvents: z.array(UsageEventInputSchema).max(200).default([]),
  requestedFeature: z.string().trim().min(1).max(64).optional(),
  stripeWebhook: StripeWebhookInputSchema.optional(),
  simulateDegraded: z.boolean().default(false),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type BillingUpdateRequest = z.infer<typeof BillingUpdateRequestSchema>;

export const BillingQuerySchema = z.object({
  id: z.string().trim().min(1).max(128).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  evaluateFeature: z.string().trim().min(1).max(64).optional(),
  simulateDegraded: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),
});
export type BillingQuery = z.infer<typeof BillingQuerySchema>;

export const BillingDeleteQuerySchema = z.object({
  id: z.string().trim().min(1).max(128),
});
export type BillingDeleteQuery = z.infer<typeof BillingDeleteQuerySchema>;

export interface StripeWebhookVerificationResult {
  verified: boolean;
  timestamp: number | null;
  payloadSha256: string;
  eventType: string | null;
  reason: string;
}

export interface EntitlementEvaluation {
  featureKey: string;
  planTier: PlanTier;
  allowed: boolean;
  cacheHit: boolean;
  evaluationLatencyMs: number;
  remainingIncludedUnits: number;
  overageActive: boolean;
  degradedFallback: boolean;
  reason: string;
  evaluatedAt: string;
}

export interface WindowedUsageSummary {
  billingWindowStart: string;
  billingWindowEnd: string;
  includedUnits: number;
  windowedUsageUnits: number;
  newlyAppliedUnits: number;
  deduplicatedEventCount: number;
  outOfWindowEventCount: number;
  overageUnits: number;
  overageChargeCents: number;
  monthlyBasePriceCents: number;
  estimatedInvoiceTotalCents: number;
  usageByMetric: Record<string, number>;
  recordedEventIds: string[];
}

export interface BillingEntitlementPayload {
  featureId: typeof BILLING_FEATURE_ID;
  action: BillingAction;
  planTier: PlanTier;
  subscriptionStatus: SubscriptionStatus;
  stripeCustomerId: string;
  stripeSubscriptionId: string | null;
  billingWindowStart: string;
  billingWindowEnd: string;
  includedUnits: number;
  windowedUsageUnits: number;
  overageUnits: number;
  overageChargeCents: number;
  monthlyBasePriceCents: number;
  estimatedInvoiceTotalCents: number;
  usageByMetric: Record<string, number>;
  entitledFeatures: string[];
  lastEntitlementCheck: EntitlementEvaluation | null;
  lastWebhookVerification: StripeWebhookVerificationResult | null;
  degradedMode: boolean;
  degradedReason: string | null;
  recordedEventIds: string[];
  metadata: Record<string, unknown>;
}

export interface BillingMutationResponse {
  featureId: typeof BILLING_FEATURE_ID;
  idempotentReplay: boolean;
  status: CoreExecutionStatus;
  record: CoreStateRow<BillingEntitlementPayload>;
  entitlement: EntitlementEvaluation | null;
  webhookVerification: StripeWebhookVerificationResult | null;
  cloudEvent: CloudEventEnvelope<BillingEntitlementPayload>;
}

export interface BillingDeleteResponse {
  featureId: typeof BILLING_FEATURE_ID;
  deleted: true;
  id: string;
  cloudEvent: CloudEventEnvelope<{ id: string; deleted: true }>;
}

export interface BillingReadResponse {
  featureId: typeof BILLING_FEATURE_ID;
  items: CoreStateRow<BillingEntitlementPayload>[];
  totalLedgerUnits: number;
  entitlement: EntitlementEvaluation | null;
}
