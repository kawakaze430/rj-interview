import {
  buildCloudEvent,
  computeHmacSha256Hex,
  computeSha256Hex,
  timingSafeEqualHex,
  type CloudEventEnvelope,
  type CoreExecutionStatus,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  WORKFLOW_BRIDGE_FEATURE_ID,
  WORKFLOW_BRIDGE_SOURCE,
  WORKFLOW_BRIDGE_TABLE,
  type CreateWorkflowBridgeInput,
  type RetryBackoffEntry,
  type WorkflowBridgeAction,
  type WorkflowBridgeDispatchAuditEntry,
  type WorkflowBridgeOutboxPayload,
  type WorkflowBridgeSignature,
  type WorkflowOutboxState,
} from "./r03_cloudevents_durable_workflow_bridge_schema";

const ENQUEUE_SLO_BUDGET_MS = 50;
const BASE_RETRY_DELAY_MS = 1_000;
const MAX_RETRY_DELAY_MS = 300_000;

export function createWorkflowBridgeSupabaseRepository(): CoreStateRepository<WorkflowBridgeOutboxPayload> {
  return createSupabaseStateRepository<WorkflowBridgeOutboxPayload>(
    WORKFLOW_BRIDGE_TABLE,
  );
}

/**
 * Generates a deterministic exponential backoff schedule with hash-derived jitter.
 */
export function buildDeterministicRetryBackoffSchedule(
  maxAttempts: number,
  seedKey: string,
  baseDelayMs = BASE_RETRY_DELAY_MS,
  maxDelayMs = MAX_RETRY_DELAY_MS,
): RetryBackoffEntry[] {
  const schedule: RetryBackoffEntry[] = [];
  let cumulativeDelayMs = 0;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const exponentialMs = baseDelayMs * Math.pow(2, attempt - 1);
    const jitterSeed = computeSha256Hex(`${seedKey}:attempt:${attempt}`);
    const jitterFraction = parseInt(jitterSeed.slice(0, 4), 16) / 65_535;
    const jitterMs = Math.round(exponentialMs * 0.15 * jitterFraction);
    const delayMs = Math.min(maxDelayMs, exponentialMs + jitterMs);
    cumulativeDelayMs += delayMs;
    schedule.push({
      attempt,
      delayMs,
      cumulativeDelayMs,
    });
  }

  return schedule;
}

/**
 * Signs a CloudEvents 1.0 envelope with HMAC-SHA256 using process.env.RJ_INTERVIEW_SIGNING_SECRET.
 * Never falls back to hardcoded secrets; returns unsigned metadata if env secret is absent.
 */
export function signCloudEventEnvelope(
  cloudEvent: CloudEventEnvelope<Record<string, unknown>>,
  env: Record<string, string | undefined> = process.env,
): WorkflowBridgeSignature {
  const secret = env.RJ_INTERVIEW_SIGNING_SECRET?.trim();
  if (!secret) {
    return {
      algorithm: "HMAC-SHA256",
      headerName: "x-rj-cloudevents-signature",
      signed: false,
      keyConfigured: false,
      digestHex: null,
    };
  }

  return {
    algorithm: "HMAC-SHA256",
    headerName: "x-rj-cloudevents-signature",
    signed: true,
    keyConfigured: true,
    digestHex: computeHmacSha256Hex(cloudEvent, secret),
  };
}

export function verifyCloudEventSignature(
  cloudEvent: CloudEventEnvelope<Record<string, unknown>>,
  signatureHex: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const secret = env.RJ_INTERVIEW_SIGNING_SECRET?.trim();
  if (!secret || !signatureHex) {
    return false;
  }
  const expected = computeHmacSha256Hex(cloudEvent, secret);
  return timingSafeEqualHex(expected, signatureHex);
}

function measureElapsedMs(startHrTime: [number, number]): number {
  const diff = process.hrtime(startHrTime);
  const rawMs = (diff[0] * 1e9 + diff[1]) / 1e6;
  return Math.round(rawMs * 1000) / 1000;
}

export interface BuildDurableOutboxParams {
  recordId: string;
  tenantId: string;
  actorId: string;
  idempotencyKey: string;
  input: CreateWorkflowBridgeInput;
  degraded: boolean;
  env?: Record<string, string | undefined>;
  now?: Date;
}

export interface BuiltDurableOutboxResult {
  status: CoreExecutionStatus;
  payload: WorkflowBridgeOutboxPayload;
  auditChecksum: string;
}

export function buildDurableOutboxRecord(
  params: BuildDurableOutboxParams,
): BuiltDurableOutboxResult {
  const startHrTime = process.hrtime();
  const now = params.now ?? new Date();
  const payloadDigestSha256 = computeSha256Hex(params.input.payload);
  const retryBackoffSchedule = buildDeterministicRetryBackoffSchedule(
    params.input.maxAttempts,
    `${params.tenantId}:${params.recordId}:${params.idempotencyKey}`,
  );

  const cloudEvent = buildCloudEvent<Record<string, unknown>>({
    source: `${WORKFLOW_BRIDGE_SOURCE}/${params.input.workflowKey}`,
    type: params.input.eventType,
    subject: params.recordId,
    tenantId: params.tenantId,
    auditChecksum: payloadDigestSha256,
    data: {
      workflowKey: params.input.workflowKey,
      destinationUrl: params.input.destinationUrl ?? null,
      payload: params.input.payload,
      maxAttempts: params.input.maxAttempts,
    },
  });

  const signature = signCloudEventEnvelope(cloudEvent, params.env);
  const enqueueLatencyMs = measureElapsedMs(startHrTime);
  const withinSloBudget = enqueueLatencyMs < ENQUEUE_SLO_BUDGET_MS;

  const firstBackoff = retryBackoffSchedule[0];
  const nextRetryAt =
    params.degraded && firstBackoff
      ? new Date(now.getTime() + firstBackoff.delayMs).toISOString()
      : null;

  const outboxState: WorkflowOutboxState = params.degraded
    ? "RETRY_SCHEDULED"
    : "QUEUED";

  const status: CoreExecutionStatus = params.degraded ? "DEGRADED" : "PENDING";

  const outboxPayload: WorkflowBridgeOutboxPayload = {
    featureId: WORKFLOW_BRIDGE_FEATURE_ID,
    workflowKey: params.input.workflowKey,
    eventType: params.input.eventType,
    destinationUrl: params.input.destinationUrl ?? null,
    outboxState,
    attemptCount: params.degraded ? 1 : 0,
    maxAttempts: params.input.maxAttempts,
    nextRetryAt,
    retryBackoffSchedule,
    enqueueLatencyMs,
    withinSloBudget,
    cloudEvent,
    signature,
    degradedMode: params.degraded,
    lastError: params.degraded
      ? "Downstream workflow bridge degraded; event durably queued for retry."
      : null,
    reviewerNotes: null,
    dispatchHistory: [],
    payloadDigestSha256,
  };

  const auditChecksum = computeSha256Hex({
    id: params.recordId,
    tenantId: params.tenantId,
    actorId: params.actorId,
    status,
    outboxState,
    attemptCount: outboxPayload.attemptCount,
    payloadDigestSha256,
    cloudEventId: cloudEvent.id,
  });

  return {
    status,
    payload: outboxPayload,
    auditChecksum,
  };
}

export interface ComputeOutboxTransitionParams {
  recordId: string;
  tenantId: string;
  actorId: string;
  current: WorkflowBridgeOutboxPayload;
  action: WorkflowBridgeAction;
  degraded: boolean;
  reviewerNotes?: string;
  now?: Date;
}

export interface OutboxTransitionResult {
  status: CoreExecutionStatus;
  payload: WorkflowBridgeOutboxPayload;
  auditChecksum: string;
}

export function computeOutboxTransition(
  params: ComputeOutboxTransitionParams,
): OutboxTransitionResult {
  const now = params.now ?? new Date();
  const fromState = params.current.outboxState;
  const reviewerNotes =
    params.reviewerNotes ?? params.current.reviewerNotes ?? null;

  let nextAttemptCount = params.current.attemptCount;
  let toState: WorkflowOutboxState = fromState;
  let status: CoreExecutionStatus = "RUNNING";
  let nextRetryAt: string | null = null;
  let lastError: string | null = null;
  let degradedMode = false;

  if (params.action === "DEAD_LETTER") {
    toState = "DEAD_LETTERED";
    status = "FAILED";
    degradedMode = params.degraded;
    lastError =
      reviewerNotes ?? "Manually moved to dead-letter queue for inspection.";
  } else if (params.action === "RESOLVE") {
    toState = "RESOLVED";
    status = "COMPLETED";
    degradedMode = false;
    lastError = null;
  } else {
    // POLL_DISPATCH or RETRY
    nextAttemptCount = params.current.attemptCount + 1;
    if (params.degraded) {
      degradedMode = true;
      if (nextAttemptCount >= params.current.maxAttempts) {
        toState = "DEAD_LETTERED";
        status = "FAILED";
        nextRetryAt = null;
        lastError = `Delivery exhausted maxAttempts (${params.current.maxAttempts}) while downstream bridge was degraded.`;
      } else {
        toState = "RETRY_SCHEDULED";
        status = "DEGRADED";
        const backoffEntry =
          params.current.retryBackoffSchedule[
            Math.min(
              nextAttemptCount - 1,
              params.current.retryBackoffSchedule.length - 1,
            )
          ];
        const delayMs = backoffEntry ? backoffEntry.delayMs : BASE_RETRY_DELAY_MS;
        nextRetryAt = new Date(now.getTime() + delayMs).toISOString();
        lastError = `Dispatch attempt ${nextAttemptCount} deferred due to degraded workflow bridge.`;
      }
    } else {
      toState = "DELIVERED";
      status = "COMPLETED";
      degradedMode = false;
      nextRetryAt = null;
      lastError = null;
    }
  }

  const auditEntry: WorkflowBridgeDispatchAuditEntry = {
    action: params.action,
    attempt: nextAttemptCount,
    fromState,
    toState,
    degraded: degradedMode,
    timestamp: now.toISOString(),
    actorId: params.actorId,
    reviewerNotes,
  };

  const updatedPayload: WorkflowBridgeOutboxPayload = {
    ...params.current,
    outboxState: toState,
    attemptCount: nextAttemptCount,
    nextRetryAt,
    degradedMode,
    lastError,
    reviewerNotes,
    dispatchHistory: [...params.current.dispatchHistory, auditEntry],
  };

  const auditChecksum = computeSha256Hex({
    id: params.recordId,
    tenantId: params.tenantId,
    actorId: params.actorId,
    status,
    outboxState: toState,
    attemptCount: nextAttemptCount,
    action: params.action,
    payloadDigestSha256: updatedPayload.payloadDigestSha256,
    historyLength: updatedPayload.dispatchHistory.length,
  });

  return {
    status,
    payload: updatedPayload,
    auditChecksum,
  };
}
