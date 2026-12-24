import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  GRADE_FIX_SLA_MS,
  INCIDENT_LAB_TABLE_NAME,
  POD_BOOT_SLA_MS,
  type CreateIncidentLabParsed,
  type IncidentLabPayload,
  type ServiceRepoSpec,
} from "./multi_repo_incident_response_lab_schema";

export function createIncidentLabSupabaseRepository(): CoreStateRepository<IncidentLabPayload> {
  return createSupabaseStateRepository<IncidentLabPayload>(INCIDENT_LAB_TABLE_NAME);
}

export function gradeIncidentServices(services: ServiceRepoSpec[]): {
  servicesTotal: number;
  testsPassingCount: number;
  rootCausesIdentifiedCount: number;
  debuggingScorePct: number;
} {
  const servicesTotal = services.length;
  const testsPassingCount = services.filter((s) => s.pytestPassed).length;
  const rootCausesIdentifiedCount = services.filter((s) => s.rootCauseIdentified).length;
  const rawPct =
    servicesTotal === 0
      ? 0
      : ((testsPassingCount * 0.6 + rootCausesIdentifiedCount * 0.4) / servicesTotal) * 100;
  return {
    servicesTotal,
    testsPassingCount,
    rootCausesIdentifiedCount,
    debuggingScorePct: Number(rawPct.toFixed(2)),
  };
}

export function buildIncidentLabPayload(
  input: CreateIncidentLabParsed,
  tenantId: string,
  degradedMode: boolean,
): IncidentLabPayload {
  const startNs = process.hrtime.bigint();
  const graded = gradeIncidentServices(input.services);
  const prPatchDigestSha256 = computeSha256Hex({
    tenantId,
    candidateSessionId: input.candidateSessionId,
    services: input.services,
    prPatchSummary: input.prPatchSummary,
  });
  const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
  const gradeLatencyMs = Math.max(0.01, Number(elapsedMs.toFixed(3)));

  return {
    candidateSessionId: input.candidateSessionId,
    scenarioTitle: input.scenarioTitle,
    labMode: degradedMode ? "OFFLINE_LOG_REPLAY_FALLBACK" : "DAYTONA_K8S_SANDBOX",
    daytonaPodBootMs: input.daytonaPodBootMs,
    gradeLatencyMs,
    withinPodBootSla: input.daytonaPodBootMs < POD_BOOT_SLA_MS,
    withinGradeSla: gradeLatencyMs < GRADE_FIX_SLA_MS,
    servicesTotal: graded.servicesTotal,
    testsPassingCount: graded.testsPassingCount,
    rootCausesIdentifiedCount: graded.rootCausesIdentifiedCount,
    debuggingScorePct: graded.debuggingScorePct,
    services: input.services,
    prPatchDigestSha256,
    degradedMode,
    reviewerNotes: null,
  };
}
