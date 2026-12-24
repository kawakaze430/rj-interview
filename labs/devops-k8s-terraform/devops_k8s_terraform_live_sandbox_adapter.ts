import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  DEVOPS_SANDBOX_TABLE_NAME,
  K3S_READY_SLA_MS,
  type CreateDevOpsSandboxParsed,
  type DevOpsSandboxPayload,
  type InfraCheck,
} from "./devops_k8s_terraform_live_sandbox_schema";

export function createDevOpsSandboxSupabaseRepository(): CoreStateRepository<DevOpsSandboxPayload> {
  return createSupabaseStateRepository<DevOpsSandboxPayload>(DEVOPS_SANDBOX_TABLE_NAME);
}

export function scoreInfraChecks(
  checks: InfraCheck[],
  terraformDriftCount: number,
): {
  checksTotal: number;
  checksPassed: number;
  criticalFailuresCount: number;
  infraScorePct: number;
} {
  const checksTotal = checks.length;
  const checksPassed = checks.filter((c) => c.passed).length;
  const criticalFailuresCount = checks.filter(
    (c) => !c.passed && c.severity === "CRITICAL",
  ).length;
  const basePct = checksTotal === 0 ? 0 : (checksPassed / checksTotal) * 100;
  const driftPenalty = Math.min(25, terraformDriftCount * 5);
  const infraScorePct = Math.max(0, Number((basePct - driftPenalty).toFixed(2)));
  return { checksTotal, checksPassed, criticalFailuresCount, infraScorePct };
}

export function buildDevOpsSandboxPayload(
  input: CreateDevOpsSandboxParsed,
  tenantId: string,
  degradedMode: boolean,
): DevOpsSandboxPayload {
  const scored = scoreInfraChecks(input.checks, input.terraformDriftCount);
  const iacStateDigestSha256 = computeSha256Hex({
    tenantId,
    candidateSessionId: input.candidateSessionId,
    clusterProfile: input.clusterProfile,
    terraformDriftCount: input.terraformDriftCount,
    checks: input.checks,
  });

  return {
    candidateSessionId: input.candidateSessionId,
    clusterProfile: input.clusterProfile,
    sandboxMode: degradedMode ? "STATIC_IAC_PLAN_FALLBACK" : "DAYTONA_K3S_ISOLATED",
    k3sReadyMs: input.k3sReadyMs,
    withinK3sReadySla: input.k3sReadyMs < K3S_READY_SLA_MS,
    networkIsolated: input.networkIsolated,
    terraformDriftCount: input.terraformDriftCount,
    checksTotal: scored.checksTotal,
    checksPassed: scored.checksPassed,
    criticalFailuresCount: scored.criticalFailuresCount,
    infraScorePct: scored.infraScorePct,
    checks: input.checks,
    iacStateDigestSha256,
    degradedMode,
    reviewerNotes: null,
  };
}
