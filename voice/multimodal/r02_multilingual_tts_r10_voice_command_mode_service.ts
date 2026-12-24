import {
  DomainError,
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
  buildCloudEvent,
  type CloudEventEnvelope,
  type CoreExecutionStatus,
  type CoreStateRepository,
  type CoreStateRow,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  buildMultilingualTtsPlan,
  buildVadEndpointingPlan,
  computePayloadChecksum,
  createSessionUuid,
  estimateTtfaLatency,
  parseVoiceCommandIntent,
} from "./r02_multilingual_tts_r10_voice_command_mode_adapter";
import {
  EVENT_SOURCE,
  EVENT_TYPE,
  FEATURE_ID,
  TABLE_NAME,
  type CreateMultilingualVoiceSessionInput,
  type MultilingualVoiceExecutionResult,
  type MultilingualVoiceSessionPayload,
  type UpdateMultilingualVoiceSessionInput,
} from "./r02_multilingual_tts_r10_voice_command_mode_schema";

export interface MultilingualVoiceServiceDeps {
  repository?: CoreStateRepository<MultilingualVoiceSessionPayload>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export interface MultilingualVoiceService {
  createSession(input: {
    tenantId: string;
    actorId: string;
    idempotencyKey: string;
    payload: CreateMultilingualVoiceSessionInput;
  }): Promise<MultilingualVoiceExecutionResult>;
  listSessions(
    tenantId: string,
    limit?: number,
  ): Promise<CoreStateRow<MultilingualVoiceSessionPayload>[]>;
  getSession(
    tenantId: string,
    id: string,
  ): Promise<CoreStateRow<MultilingualVoiceSessionPayload>>;
  updateSession(input: {
    tenantId: string;
    actorId: string;
    payload: UpdateMultilingualVoiceSessionInput;
  }): Promise<{
    data: CoreStateRow<MultilingualVoiceSessionPayload>;
    event: CloudEventEnvelope<MultilingualVoiceSessionPayload>;
  }>;
  deleteSession(input: {
    tenantId: string;
    actorId: string;
    id: string;
  }): Promise<{ deleted: true; id: string }>;
}

function assertRateLimit(
  rateLimiter: TenantTokenBucketLimiter,
  tenantId: string,
): void {
  const decision = rateLimiter.consume(tenantId, 1);
  if (!decision.allowed) {
    throw new DomainError(
      "RATE_LIMIT_EXCEEDED",
      "Tenant rate limit exceeded for multilingual voice session endpoint.",
      429,
      {
        remaining: decision.remaining,
        retryAfterSeconds: decision.retryAfterSeconds,
      },
    );
  }
}

function buildPayloadAndStatus(input: {
  sessionId: string;
  interviewId: string;
  locale: CreateMultilingualVoiceSessionInput["locale"];
  utteranceText: string;
  voiceCommandTranscript?: string;
  codec: CreateMultilingualVoiceSessionInput["codec"];
  speakingRate: number;
  pitchSemitones: number;
  sampleRateHz: number;
  vad?: CreateMultilingualVoiceSessionInput["vad"];
  simulateDegraded: boolean;
  circuitBreakerOpen: boolean;
  metadata: Record<string, unknown>;
}): {
  payload: MultilingualVoiceSessionPayload;
  status: CoreExecutionStatus;
} {
  const degradedReason = input.circuitBreakerOpen
    ? "circuit_breaker_open"
    : input.simulateDegraded
      ? "caller_requested_degraded"
      : null;
  const degraded = degradedReason !== null;

  const ttsPlan = buildMultilingualTtsPlan({
    locale: input.locale,
    utteranceText: input.utteranceText,
    codec: input.codec,
    speakingRate: input.speakingRate,
    pitchSemitones: input.pitchSemitones,
    sampleRateHz: input.sampleRateHz,
    degraded,
  });

  const vadPlan = buildVadEndpointingPlan(input.vad, input.sampleRateHz);
  const commandResult = parseVoiceCommandIntent(input.voiceCommandTranscript);
  const { ttfaMs, withinTtfaSla } = estimateTtfaLatency({
    locale: input.locale,
    codec: input.codec,
    speakingRate: input.speakingRate,
    degraded,
  });

  const payload: MultilingualVoiceSessionPayload = {
    featureId: FEATURE_ID,
    sessionId: input.sessionId,
    interviewId: input.interviewId,
    locale: input.locale,
    utteranceText: input.utteranceText,
    voiceCommandTranscript: input.voiceCommandTranscript ?? null,
    deliveryMode: degraded
      ? "text_only_fallback"
      : "multilingual_voice_streaming",
    degradedReason,
    ttfaMs,
    withinTtfaSla,
    ttsPlan,
    vadPlan,
    commandResult,
    metadata: input.metadata,
  };

  return {
    payload,
    status: degraded ? "DEGRADED" : "COMPLETED",
  };
}

export function createMultilingualVoiceService(
  deps: MultilingualVoiceServiceDeps = {},
): MultilingualVoiceService {
  const repository =
    deps.repository ??
    createSupabaseStateRepository<MultilingualVoiceSessionPayload>(TABLE_NAME);
  const circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
  const rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();

  return {
    async createSession(input): Promise<MultilingualVoiceExecutionResult> {
      assertRateLimit(rateLimiter, input.tenantId);

      const existing = await repository.findByIdempotencyKey(
        input.tenantId,
        input.idempotencyKey,
      );
      if (existing) {
        const replayEvent = buildCloudEvent({
          source: EVENT_SOURCE,
          type: EVENT_TYPE,
          subject: existing.id,
          tenantId: input.tenantId,
          auditChecksum: existing.audit_checksum,
          data: existing.payload_json,
        });
        return {
          data: existing,
          event: replayEvent,
          replayed: true,
        };
      }

      const id = createSessionUuid();
      const sessionId = input.payload.sessionId ?? id;
      const circuitBreakerOpen = circuitBreaker.isOpen(input.tenantId);

      const { payload, status } = buildPayloadAndStatus({
        sessionId,
        interviewId: input.payload.interviewId,
        locale: input.payload.locale,
        utteranceText: input.payload.utteranceText,
        voiceCommandTranscript: input.payload.voiceCommandTranscript,
        codec: input.payload.codec,
        speakingRate: input.payload.speakingRate,
        pitchSemitones: input.payload.pitchSemitones,
        sampleRateHz: input.payload.sampleRateHz,
        vad: input.payload.vad,
        simulateDegraded: Boolean(input.payload.simulateDegraded),
        circuitBreakerOpen,
        metadata: input.payload.metadata ?? {},
      });

      const auditChecksum = computePayloadChecksum(payload);

      const row = await repository.insert({
        id,
        tenant_id: input.tenantId,
        actor_id: input.actorId,
        idempotency_key: input.idempotencyKey,
        status,
        payload_json: payload,
        audit_checksum: auditChecksum,
      });

      const unitsConsumed =
        status === "DEGRADED"
          ? 1
          : Math.max(1, Math.ceil(input.payload.utteranceText.length / 100));

      await repository.recordUsage({
        tenant_id: input.tenantId,
        actor_id: input.actorId,
        feature_id: FEATURE_ID,
        resource_id: row.id,
        units_consumed: unitsConsumed,
        event_type: EVENT_TYPE,
        audit_checksum: auditChecksum,
      });

      if (!circuitBreakerOpen && !input.payload.simulateDegraded) {
        circuitBreaker.recordSuccess(input.tenantId);
      }

      const event = buildCloudEvent({
        source: EVENT_SOURCE,
        type: EVENT_TYPE,
        subject: row.id,
        tenantId: input.tenantId,
        auditChecksum: row.audit_checksum,
        data: row.payload_json,
      });

      return {
        data: row,
        event,
        replayed: false,
      };
    },

    async listSessions(tenantId, limit = 50) {
      assertRateLimit(rateLimiter, tenantId);
      return repository.listByTenant(tenantId, limit);
    },

    async getSession(tenantId, id) {
      assertRateLimit(rateLimiter, tenantId);
      const row = await repository.findById(tenantId, id);
      if (!row) {
        throw new DomainError(
          "NOT_FOUND",
          `Multilingual voice session '${id}' was not found.`,
          404,
        );
      }
      return row;
    },

    async updateSession(input) {
      assertRateLimit(rateLimiter, input.tenantId);

      const existing = await repository.findById(
        input.tenantId,
        input.payload.id,
      );
      if (!existing) {
        throw new DomainError(
          "NOT_FOUND",
          `Multilingual voice session '${input.payload.id}' was not found.`,
          404,
        );
      }

      const prev = existing.payload_json;
      const circuitBreakerOpen = circuitBreaker.isOpen(input.tenantId);
      const simulateDegraded =
        input.payload.simulateDegraded ??
        prev.degradedReason === "caller_requested_degraded";

      const { payload, status } = buildPayloadAndStatus({
        sessionId: prev.sessionId,
        interviewId: prev.interviewId,
        locale: input.payload.locale ?? prev.locale,
        utteranceText: input.payload.utteranceText ?? prev.utteranceText,
        voiceCommandTranscript:
          input.payload.voiceCommandTranscript !== undefined
            ? input.payload.voiceCommandTranscript
            : (prev.voiceCommandTranscript ?? undefined),
        codec: input.payload.codec ?? prev.ttsPlan.codec,
        speakingRate: input.payload.speakingRate ?? prev.ttsPlan.speakingRate,
        pitchSemitones:
          input.payload.pitchSemitones ?? prev.ttsPlan.pitchSemitones,
        sampleRateHz: input.payload.sampleRateHz ?? prev.ttsPlan.sampleRateHz,
        vad: input.payload.vad ?? {
          threshold: prev.vadPlan.threshold,
          silenceTimeoutMs: prev.vadPlan.silenceTimeoutMs,
          minSpeechMs: prev.vadPlan.minSpeechMs,
          prefixPaddingMs: prev.vadPlan.prefixPaddingMs,
        },
        simulateDegraded,
        circuitBreakerOpen,
        metadata: input.payload.metadata ?? prev.metadata,
      });

      const auditChecksum = computePayloadChecksum(payload);

      const updated = await repository.updateWithOptimisticLock({
        tenantId: input.tenantId,
        id: input.payload.id,
        expectedVersion: input.payload.expectedVersion,
        status,
        payload_json: payload,
        audit_checksum: auditChecksum,
      });

      if (!updated) {
        throw new DomainError(
          "VERSION_CONFLICT",
          `Optimistic lock conflict updating session '${input.payload.id}' at version ${input.payload.expectedVersion}.`,
          409,
        );
      }

      await repository.recordUsage({
        tenant_id: input.tenantId,
        actor_id: input.actorId,
        feature_id: FEATURE_ID,
        resource_id: updated.id,
        units_consumed: 1,
        event_type: EVENT_TYPE,
        audit_checksum: auditChecksum,
      });

      const event = buildCloudEvent({
        source: EVENT_SOURCE,
        type: EVENT_TYPE,
        subject: updated.id,
        tenantId: input.tenantId,
        auditChecksum: updated.audit_checksum,
        data: updated.payload_json,
      });

      return {
        data: updated,
        event,
      };
    },

    async deleteSession(input) {
      assertRateLimit(rateLimiter, input.tenantId);

      const deleted = await repository.deleteById(input.tenantId, input.id);
      if (!deleted) {
        throw new DomainError(
          "NOT_FOUND",
          `Multilingual voice session '${input.id}' was not found.`,
          404,
        );
      }

      return {
        deleted: true,
        id: input.id,
      };
    },
  };
}
