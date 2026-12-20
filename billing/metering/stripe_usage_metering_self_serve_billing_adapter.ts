import crypto from "node:crypto";
import {
  computeSha256Hex,
  DomainError,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  BILLING_TABLE_NAME,
  type BillingEntitlementPayload,
  type StripeWebhookInput,
  type StripeWebhookVerificationResult,
} from "./stripe_usage_metering_self_serve_billing_schema";

export interface BillingEntitlementAdapter {
  readonly repository: CoreStateRepository<BillingEntitlementPayload>;
  verifyStripeWebhook(
    input: StripeWebhookInput,
    nowMs?: number,
  ): StripeWebhookVerificationResult;
}

export interface LiveBillingAdapterOptions {
  repository?: CoreStateRepository<BillingEntitlementPayload>;
  getWebhookSecret?: () => string | undefined;
}

interface ParsedStripeSignatureHeader {
  timestamp: number | null;
  v1Signatures: string[];
}

function parseStripeSignatureHeader(header: string): ParsedStripeSignatureHeader {
  const parts = header
    .split(",")
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);

  let timestamp: number | null = null;
  const v1Signatures: string[] = [];

  for (const part of parts) {
    const eqIndex = part.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    const value = part.slice(eqIndex + 1).trim();
    if (key === "t" && /^\d+$/.test(value)) {
      timestamp = Number.parseInt(value, 10);
    } else if (key === "v1" && /^[0-9a-fA-F]{64}$/.test(value)) {
      v1Signatures.push(value.toLowerCase());
    }
  }

  return { timestamp, v1Signatures };
}

function extractStripeEventType(rawPayload: string): string | null {
  try {
    const parsed = JSON.parse(rawPayload) as unknown;
    if (
      parsed !== null &&
      typeof parsed === "object" &&
      "type" in parsed &&
      typeof (parsed as { type?: unknown }).type === "string"
    ) {
      return (parsed as { type: string }).type;
    }
    return null;
  } catch {
    return null;
  }
}

export function verifyStripeWebhookWithSecret(
  input: StripeWebhookInput,
  secret: string | undefined,
  nowMs = Date.now(),
): StripeWebhookVerificationResult {
  const trimmedSecret = secret?.trim();
  if (!trimmedSecret) {
    throw new DomainError(
      "STRIPE_WEBHOOK_SECRET_MISSING",
      "STRIPE_WEBHOOK_SECRET environment variable is required to verify Stripe webhooks.",
      503,
    );
  }

  const payloadSha256 = computeSha256Hex(input.rawPayload);
  const eventType = extractStripeEventType(input.rawPayload);
  const parsed = parseStripeSignatureHeader(input.signatureHeader);

  if (parsed.timestamp === null || parsed.v1Signatures.length === 0) {
    return {
      verified: false,
      timestamp: parsed.timestamp,
      payloadSha256,
      eventType,
      reason: "Malformed Stripe-Signature header; missing t or v1 hex signature.",
    };
  }

  const nowEpochSec = Math.floor(nowMs / 1000);
  if (Math.abs(nowEpochSec - parsed.timestamp) > input.toleranceSeconds) {
    return {
      verified: false,
      timestamp: parsed.timestamp,
      payloadSha256,
      eventType,
      reason: `Stripe webhook timestamp outside allowed tolerance (${input.toleranceSeconds}s).`,
    };
  }

  const signedPayload = `${parsed.timestamp}.${input.rawPayload}`;
  const expectedDigest = crypto
    .createHmac("sha256", trimmedSecret)
    .update(signedPayload, "utf8")
    .digest();

  let matched = false;
  for (const candidateHex of parsed.v1Signatures) {
    const candidateBuffer = Buffer.from(candidateHex, "hex");
    if (
      candidateBuffer.length === expectedDigest.length &&
      crypto.timingSafeEqual(expectedDigest, candidateBuffer)
    ) {
      matched = true;
      break;
    }
  }

  return {
    verified: matched,
    timestamp: parsed.timestamp,
    payloadSha256,
    eventType,
    reason: matched
      ? "Stripe HMAC-SHA256 webhook signature verified."
      : "Stripe HMAC-SHA256 webhook signature mismatch.",
  };
}

export function createLiveBillingEntitlementAdapter(
  options: LiveBillingAdapterOptions = {},
): BillingEntitlementAdapter {
  const repository =
    options.repository ??
    createSupabaseStateRepository<BillingEntitlementPayload>(BILLING_TABLE_NAME);

  const getWebhookSecret =
    options.getWebhookSecret ?? (() => process.env.STRIPE_WEBHOOK_SECRET);

  return {
    repository,
    verifyStripeWebhook(
      input: StripeWebhookInput,
      nowMs = Date.now(),
    ): StripeWebhookVerificationResult {
      return verifyStripeWebhookWithSecret(input, getWebhookSecret(), nowMs);
    },
  };
}
