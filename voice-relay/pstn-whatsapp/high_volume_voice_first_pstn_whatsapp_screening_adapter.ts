import crypto from "node:crypto";
import {
  computeHmacSha256Hex,
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  ADVANCE_THRESHOLD_SCORE,
  CONCURRENCY_TARGET,
  LATENCY_SLA_MS,
  PSTN_WHATSAPP_SCREENING_TABLE_NAME,
  type CreatePstnWhatsappScreeningParsed,
  type PstnWhatsappScreeningPayload,
} from "./high_volume_voice_first_pstn_whatsapp_screening_schema";

export function createPstnWhatsappScreeningSupabaseRepository(): CoreStateRepository<PstnWhatsappScreeningPayload> {
  return createSupabaseStateRepository<PstnWhatsappScreeningPayload>(
    PSTN_WHATSAPP_SCREENING_TABLE_NAME,
  );
}

function roundTo2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function verifyWebhookSignature(
  input: CreatePstnWhatsappScreeningParsed,
  tenantId: string,
): boolean {
  const secret = process.env.VOICE_RELAY_WEBHOOK_SECRET;
  const providedHex = input.webhookSignatureHex;
  if (!secret || !providedHex) {
    return false;
  }

  if (!/^[0-9a-fA-F]+$/.test(providedHex) || providedHex.length % 2 !== 0) {
    return false;
  }

  const expectedHex = computeHmacSha256Hex(
    {
      tenantId,
      campaignId: input.campaignId,
      channel: input.channel,
      languageCode: input.languageCode,
      concurrentScreensActive: input.concurrentScreensActive,
      turnLatencyMs: input.turnLatencyMs,
      candidateResponses: input.candidateResponses,
    },
    secret,
  );

  const expectedBuf = Buffer.from(expectedHex, "hex");
  const providedBuf = Buffer.from(providedHex, "hex");
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

export function buildPstnWhatsappScreeningPayload(
  input: CreatePstnWhatsappScreeningParsed,
  tenantId: string,
  degradedMode: boolean,
): PstnWhatsappScreeningPayload {
  const total = input.candidateResponses.length;
  let confirmedAvailability = 0;
  let verifiedCertifications = 0;
  let clarityTotal = 0;

  for (const response of input.candidateResponses) {
    if (response.availabilityConfirmed) confirmedAvailability += 1;
    if (response.certificationVerified) verifiedCertifications += 1;
    clarityTotal += response.verbalClarityScore;
  }

  const availabilityScorePct = roundTo2((confirmedAvailability / total) * 100);
  const certificationPassRatePct = roundTo2((verifiedCertifications / total) * 100);
  const avgVerbalClarityPct = roundTo2(clarityTotal / total);
  const frontlineReadinessScore = roundTo2(
    availabilityScorePct * 0.35 +
      certificationPassRatePct * 0.35 +
      avgVerbalClarityPct * 0.3,
  );

  const within350msLatencySla = input.turnLatencyMs < LATENCY_SLA_MS;
  const meets5kConcurrencyTarget =
    input.concurrentScreensActive <= CONCURRENCY_TARGET && within350msLatencySla;
  const recommendedAdvance = frontlineReadinessScore >= ADVANCE_THRESHOLD_SCORE;
  const webhookVerified = verifyWebhookSignature(input, tenantId);
  const relayMode: PstnWhatsappScreeningPayload["relayMode"] = degradedMode
    ? "ASYNC_VOICEMAIL_FALLBACK"
    : "REALTIME_VOICE_FIRST";

  const screeningDigestSha256 = computeSha256Hex({
    tenantId,
    campaignId: input.campaignId,
    channel: input.channel,
    languageCode: input.languageCode,
    concurrentScreensActive: input.concurrentScreensActive,
    turnLatencyMs: input.turnLatencyMs,
    candidateResponses: input.candidateResponses,
    availabilityScorePct,
    certificationPassRatePct,
    avgVerbalClarityPct,
    frontlineReadinessScore,
    within350msLatencySla,
    meets5kConcurrencyTarget,
    recommendedAdvance,
    webhookVerified,
    relayMode,
    degradedMode,
  });

  return {
    campaignId: input.campaignId,
    channel: input.channel,
    languageCode: input.languageCode,
    concurrentScreensActive: input.concurrentScreensActive,
    turnLatencyMs: input.turnLatencyMs,
    candidateResponseCount: total,
    candidateResponses: input.candidateResponses,
    availabilityScorePct,
    certificationPassRatePct,
    avgVerbalClarityPct,
    frontlineReadinessScore,
    within350msLatencySla,
    meets5kConcurrencyTarget,
    recommendedAdvance,
    webhookVerified,
    relayMode,
    screeningDigestSha256,
    degradedMode,
    reviewerNotes: null,
  };
}
