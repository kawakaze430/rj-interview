import crypto from "node:crypto";
import {
  computeHmacSha256Hex,
  computeSha256Hex,
} from "../shared/production_kernel";
import type {
  AsyncPortalDeliveryEnvelope,
  AsyncPortalPayload,
  AsyncPortalStatus,
  CreateAsyncPortalInput,
  UpdateAsyncPortalInput,
  WebhookDeliveryAttempt,
} from "./recruiter_async_screen_portals_schema";

const ASYNC_PORTAL_EVENT_TYPE =
  "com.vitatalent.r04.recruiter_async_screen_portals.v1";
const ASYNC_PORTAL_SOURCE = "/api/v2/rj_interview/recruiter-async-screen-portals";
const MAX_BACKOFF_MS = 60_000;

export function allowedCallback(tenant: string, value: string, config=process.env.R04_PORTAL_CALLBACKS): boolean {
  if (!config) return false;
  try {
    const url=new URL(value);
    const targets: unknown=JSON.parse(config);
    if (!targets || typeof targets!=="object" || !Object.hasOwn(targets,tenant)) return false;
    const list=(targets as Record<string,unknown>)[tenant];
    return Array.isArray(list) && list.includes(url.href) && url.protocol==="https:" &&
      !url.username && !url.password && !url.hash && !url.search && !url.port &&
      /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname) && !url.hostname.endsWith(".local");
  } catch { return false; }
}

/** Stable per portal/attempt, with jitter preserved even at the backoff ceiling. */
export function computeJitteredBackoffMs(
  attempt: number,
  baseMs = 500,
  portalSeed = "",
): number {
  const normalizedAttempt = Number.isFinite(attempt)
    ? Math.min(32, Math.max(1, Math.floor(attempt)))
    : 1;
  const normalizedBase = Number.isFinite(baseMs)
    ? Math.min(MAX_BACKOFF_MS, Math.max(50, Math.floor(baseMs)))
    : 500;
  const exponentialMs = Math.min(
    normalizedBase * Math.pow(2, normalizedAttempt - 1),
    MAX_BACKOFF_MS,
  );
  const digestHex = computeSha256Hex({
    scope: "r04-f07:backoff",
    attempt: normalizedAttempt,
    baseMs: normalizedBase,
    portalSeed,
  });
  const hashInt = parseInt(digestHex.slice(0, 8), 16);
  const maxJitterMs = Math.floor(exponentialMs * 0.25);
  const floorMs = Math.min(exponentialMs, MAX_BACKOFF_MS - maxJitterMs);
  return floorMs + hashInt % (maxJitterMs + 1);
}

function buildSignedDeliveryEnvelope(params: {
  subject: string;
  issuedAt: string;
  signableBody: Record<string, unknown>;
}): AsyncPortalDeliveryEnvelope {
  const payloadSha256 = computeSha256Hex(params.signableBody);
  const rawSecret = process.env.RJ_INTERVIEW_SIGNING_SECRET;
  const signingSecret =
    typeof rawSecret === "string" && rawSecret.trim().length > 0
      ? rawSecret.trim()
      : null;

  if (signingSecret) {
    const hmacSignature = computeHmacSha256Hex(
      {
        specversion: "1.0",
        eventType: ASYNC_PORTAL_EVENT_TYPE,
        source: ASYNC_PORTAL_SOURCE,
        subject: params.subject,
        issuedAt: params.issuedAt,
        payloadSha256,
      },
      signingSecret,
    );
    return {
      specversion: "1.0",
      eventType: ASYNC_PORTAL_EVENT_TYPE,
      source: ASYNC_PORTAL_SOURCE,
      subject: params.subject,
      datacontenttype: "application/json",
      issuedAt: params.issuedAt,
      payloadSha256,
      hmacSigned: true,
      hmacSignature,
    };
  }

  return {
    specversion: "1.0",
    eventType: ASYNC_PORTAL_EVENT_TYPE,
    source: ASYNC_PORTAL_SOURCE,
    subject: params.subject,
    datacontenttype: "application/json",
    issuedAt: params.issuedAt,
    payloadSha256,
    hmacSigned: false,
  };
}

function buildInitialRetrySchedule(params: {
  targetWebhookUrl: string | null;
  maxRetries: number;
  degradedMode: boolean;
  fallbackReason: string | null;
  envelope: AsyncPortalDeliveryEnvelope;
  nowMs: number;
  portalSeed: string;
}): WebhookDeliveryAttempt[] {
  if (!params.targetWebhookUrl) {
    return [];
  }

  const signaturePrefix = params.envelope.hmacSignature
    ? params.envelope.hmacSignature.slice(0, 12)
    : undefined;
  const totalScheduled = Math.max(1, params.maxRetries);
  const attempts: WebhookDeliveryAttempt[] = [];
  let cumulativeDelayMs = 0;

  for (let attempt = 1; attempt <= totalScheduled; attempt += 1) {
    const delayMs = computeJitteredBackoffMs(attempt, 500, params.portalSeed);
    cumulativeDelayMs += delayMs;
    const isDegradedInitial = params.degradedMode && attempt === 1;
    attempts.push({
      attemptNumber: attempt,
      scheduledDelayMs: delayMs,
      scheduledAt: new Date(params.nowMs + cumulativeDelayMs).toISOString(),
      status: isDegradedInitial ? "DEGRADED_FALLBACK" : "SCHEDULED",
      signatureIncluded: params.envelope.hmacSigned,
      ...(signaturePrefix ? { signatureSha256Prefix: signaturePrefix } : {}),
      ...(isDegradedInitial
        ? {
            errorReason:
              params.fallbackReason ??
              "Webhook delivery deferred while circuit breaker or degraded mode is active.",
          }
        : {}),
    });
  }

  return attempts;
}

export function buildAsyncPortalPayload(
  input: CreateAsyncPortalInput,
  degradedMode: boolean,
  fallbackReason?: string,
): AsyncPortalPayload {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const expiresAt = new Date(
    nowMs + input.deadlineHours * 3_600_000,
  ).toISOString();

  // Derive a SHA-256 portal link token digest from ephemeral entropy; never persist raw secrets.
  const ephemeralEntropy = crypto.randomBytes(32).toString("hex");
  const portalTokenSha256 = computeSha256Hex(
    `${input.jobReqId}:${input.portalTitle}:${nowIso}:${ephemeralEntropy}`,
  );

  const targetWebhookUrl = input.targetWebhookUrl ?? null;
  const resolvedFallbackReason = degradedMode
    ? (fallbackReason ?? "Degraded async portal delivery fallback active.")
    : null;
  const portalStatus: AsyncPortalStatus =
    degradedMode && targetWebhookUrl ? "RETRY_QUEUED" : "ACTIVE";

  const deliveryEnvelope = buildSignedDeliveryEnvelope({
    subject: input.jobReqId,
    issuedAt: nowIso,
    signableBody: {
      portalTitle: input.portalTitle,
      jobReqId: input.jobReqId,
      portalStatus,
      portalTokenSha256,
      questionPrompts: input.questionPrompts,
      deadlineHours: input.deadlineHours,
      expiresAt,
      maxRetries: input.maxRetries,
      targetWebhookUrl,
    },
  });

  const deliveryAttempts = buildInitialRetrySchedule({
    targetWebhookUrl,
    maxRetries: input.maxRetries,
    degradedMode,
    fallbackReason: resolvedFallbackReason,
    envelope: deliveryEnvelope,
    nowMs,
    portalSeed: portalTokenSha256,
  });

  return {
    portalTitle: input.portalTitle,
    jobReqId: input.jobReqId,
    portalStatus,
    portalTokenSha256,
    questionPrompts: [...input.questionPrompts],
    questionCount: input.questionPrompts.length,
    deadlineHours: input.deadlineHours,
    expiresAt,
    maxRetries: input.maxRetries,
    targetWebhookUrl,
    reviewerNotes: null,
    deliveryEnvelope,
    deliveryAttempts,
    retryCount: 0,
    degradedMode,
    fallbackReason: resolvedFallbackReason,
  };
}

export function updateAsyncPortalPayload(
  existing: AsyncPortalPayload,
  input: UpdateAsyncPortalInput,
  degradedMode: boolean,
  fallbackReason?: string,
): AsyncPortalPayload {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const resolvedFallbackReason = degradedMode
    ? (fallbackReason ?? "Degraded async portal delivery fallback active.")
    : null;

  let nextStatus: AsyncPortalStatus =
    input.portalStatus ?? existing.portalStatus;
  if (!input.portalStatus && existing.targetWebhookUrl && (input.triggerRetry || degradedMode)) {
    nextStatus = "RETRY_QUEUED";
  }

  const nextReviewerNotes =
    input.reviewerNotes !== undefined
      ? input.reviewerNotes
      : existing.reviewerNotes;

  const nextRetryCount = input.triggerRetry
    ? existing.retryCount + 1
    : existing.retryCount;

  const deliveryEnvelope = buildSignedDeliveryEnvelope({
    subject: existing.jobReqId,
    issuedAt: nowIso,
    signableBody: {
      portalTitle: existing.portalTitle,
      jobReqId: existing.jobReqId,
      portalStatus: nextStatus,
      portalTokenSha256: existing.portalTokenSha256,
      questionPrompts: existing.questionPrompts,
      deadlineHours: existing.deadlineHours,
      expiresAt: existing.expiresAt,
      maxRetries: existing.maxRetries,
      targetWebhookUrl: existing.targetWebhookUrl,
      reviewerNotes: nextReviewerNotes,
      retryCount: nextRetryCount,
    },
  });

  const nextAttempts: WebhookDeliveryAttempt[] = [...existing.deliveryAttempts];
  if (input.triggerRetry) {
    const attemptNumber = nextAttempts.length + 1;
    const scheduledDelayMs = existing.targetWebhookUrl
      ? computeJitteredBackoffMs(attemptNumber, 500, existing.portalTokenSha256)
      : 0;
    const priorScheduleMs = nextAttempts.reduce((latest, attempt) => {
      const time = Date.parse(attempt.scheduledAt);
      return Number.isFinite(time) ? Math.max(latest, time) : latest;
    }, nowMs);
    const signaturePrefix = deliveryEnvelope.hmacSignature
      ? deliveryEnvelope.hmacSignature.slice(0, 12)
      : undefined;

    nextAttempts.push({
      attemptNumber,
      scheduledDelayMs,
      scheduledAt: new Date(priorScheduleMs + scheduledDelayMs).toISOString(),
      status: !existing.targetWebhookUrl
        ? "SKIPPED"
        : degradedMode
          ? "DEGRADED_FALLBACK"
          : "SCHEDULED",
      signatureIncluded: deliveryEnvelope.hmacSigned,
      ...(signaturePrefix ? { signatureSha256Prefix: signaturePrefix } : {}),
      ...(!existing.targetWebhookUrl
        ? { errorReason: "No targetWebhookUrl configured on portal." }
        : degradedMode
          ? {
              errorReason:
                resolvedFallbackReason ??
                "Retry deferred while degraded mode is active.",
            }
          : {}),
    });
  }

  return {
    ...existing,
    portalStatus: nextStatus,
    reviewerNotes: nextReviewerNotes,
    deliveryEnvelope,
    deliveryAttempts: nextAttempts,
    retryCount: nextRetryCount,
    degradedMode,
    fallbackReason: resolvedFallbackReason,
  };
}
