import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  CX_DEESCALATION_SCORING_SLA_MS,
  CX_DEESCALATION_SIM_TABLE_NAME,
  type CreateCxDeescalationSimParsed,
  type CxDeescalationSimPayload,
} from "./live_customer_support_de_escalation_simulator_schema";

export function createCxDeescalationSimSupabaseRepository(): CoreStateRepository<CxDeescalationSimPayload> {
  return createSupabaseStateRepository<CxDeescalationSimPayload>(CX_DEESCALATION_SIM_TABLE_NAME);
}

export function buildCxDeescalationSimPayload(
  input: CreateCxDeescalationSimParsed,
  tenantId: string,
  degradedMode: boolean,
): CxDeescalationSimPayload {
  const count = input.ticketsHandled.length;
  let totalEmpathy = 0;
  let totalPolicy = 0;
  let totalResolution = 0;
  let deEscalatedCount = 0;

  for (const ticket of input.ticketsHandled) {
    totalEmpathy += ticket.empathyScore;
    totalPolicy += ticket.policyAdherenceScore;
    totalResolution += ticket.resolutionAccuracyScore;
    if (ticket.deEscalated) {
      deEscalatedCount += 1;
    }
  }

  const averageEmpathyPct = Number((totalEmpathy / count).toFixed(2));
  const averagePolicyAdherencePct = Number((totalPolicy / count).toFixed(2));
  const averageResolutionAccuracyPct = Number((totalResolution / count).toFixed(2));
  const deEscalationRatePct = Number(((deEscalatedCount / count) * 100).toFixed(2));

  const compositeScorePct =
    averageEmpathyPct * 0.35 +
    averagePolicyAdherencePct * 0.25 +
    averageResolutionAccuracyPct * 0.25 +
    deEscalationRatePct * 0.15;
  const predictedCsatScore = Number(
    Math.max(0, Math.min(5, (compositeScorePct / 100) * 5)).toFixed(2),
  );
  const withinScoringSla = input.scoringLatencyMs < CX_DEESCALATION_SCORING_SLA_MS;

  const simulationDigestSha256 = computeSha256Hex({
    tenantId,
    candidateSessionId: input.candidateSessionId,
    personaSeverity: input.personaSeverity,
    ticketsCount: count,
    averageEmpathyPct,
    averagePolicyAdherencePct,
    averageResolutionAccuracyPct,
    deEscalationRatePct,
    predictedCsatScore,
    withinScoringSla,
    degradedMode,
  });

  return {
    candidateSessionId: input.candidateSessionId,
    personaSeverity: input.personaSeverity,
    simMode: degradedMode ? "TEXT_INBOX_ONLY_FALLBACK" : "OMNICHANNEL_LIVE_SIM",
    ticketsCount: count,
    averageEmpathyPct,
    averagePolicyAdherencePct,
    averageResolutionAccuracyPct,
    deEscalationRatePct,
    predictedCsatScore,
    scoringLatencyMs: input.scoringLatencyMs,
    withinScoringSla,
    simulationDigestSha256,
    degradedMode,
    reviewerNotes: null,
  };
}
