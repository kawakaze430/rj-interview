import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  COLD_CLUSTER_BOOT_SLA_SECONDS,
  SOVEREIGN_TABLE_NAME,
  type CreateSovereignReleaseParsed,
  type SovereignReleasePayload,
} from "./air_gapped_sovereign_docker_helm_bundle_schema";

export function createSovereignReleaseSupabaseRepository(): CoreStateRepository<SovereignReleasePayload> {
  return createSupabaseStateRepository<SovereignReleasePayload>(SOVEREIGN_TABLE_NAME);
}

export function buildSovereignReleasePayload(
  input: CreateSovereignReleaseParsed,
  tenantId: string,
  degradedMode: boolean,
): SovereignReleasePayload {
  const normalizedPins = [...input.imagePins].sort((a, b) =>
    a.component.localeCompare(b.component),
  );

  const bundleManifestDigestSha256 = computeSha256Hex({
    tenantId,
    releaseVersion: input.releaseVersion,
    clusterRegion: input.clusterRegion,
    topology: input.topology,
    helmChartVersion: input.helmChartVersion,
    gitOpsCommitSha: input.gitOpsCommitSha.toLowerCase(),
    airGappedEgressBlocked: input.airGappedEgressBlocked,
    imagePins: normalizedPins,
  });

  return {
    releaseVersion: input.releaseVersion,
    clusterRegion: input.clusterRegion,
    topology: input.topology,
    helmChartVersion: input.helmChartVersion,
    gitOpsCommitSha: input.gitOpsCommitSha.toLowerCase(),
    airGappedEgressBlocked: input.airGappedEgressBlocked,
    reconciliationState: degradedMode ? "DRIFT_FALLBACK_FROZEN" : "RECONCILED",
    pinnedImageCount: normalizedPins.length,
    imagePins: normalizedPins,
    bundleManifestDigestSha256,
    estimatedColdBootSeconds: input.estimatedColdBootSeconds,
    withinColdBootSla: input.estimatedColdBootSeconds < COLD_CLUSTER_BOOT_SLA_SECONDS,
    degradedMode,
    reviewerNotes: null,
  };
}
