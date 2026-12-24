import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  GLOBAL_TTFB_SLA_MS,
  MULTI_REGION_TABLE_NAME,
  type CloudRegion,
  type CreateMultiRegionShardParsed,
  type MultiRegionShardPayload,
  type RegionProbe,
} from "./active_active_multi_region_geo_replication_schema";

export function createMultiRegionSupabaseRepository(): CoreStateRepository<MultiRegionShardPayload> {
  return createSupabaseStateRepository<MultiRegionShardPayload>(MULTI_REGION_TABLE_NAME);
}

export function evaluateRegionRouting(
  homeRegion: CloudRegion,
  probes: RegionProbe[],
  degradedMode: boolean,
  dataResidencyPinned = false,
): {
  activeSelectedRegion: CloudRegion;
  globalP95TtfbMs: number;
  maxReplicationLagMs: number;
  withinGlobalTtfbSla: boolean;
} {
  const healthyProbes = probes.filter((p) => p.healthy);
  const candidates = healthyProbes.length > 0 ? healthyProbes : probes;
  const sortedByTtfb = [...candidates].sort((a, b) => a.ttfbMs - b.ttfbMs);
  const p95Idx = Math.min(
    sortedByTtfb.length - 1,
    Math.max(0, Math.ceil(sortedByTtfb.length * 0.95) - 1),
  );
  const globalP95TtfbMs = Number(sortedByTtfb[p95Idx].ttfbMs.toFixed(2));
  const maxReplicationLagMs = Math.max(...candidates.map((p) => p.replicationLagMs));
  const activeSelectedRegion =
    degradedMode || dataResidencyPinned ? homeRegion : sortedByTtfb[0].region;

  return {
    activeSelectedRegion,
    globalP95TtfbMs,
    maxReplicationLagMs,
    withinGlobalTtfbSla: globalP95TtfbMs < GLOBAL_TTFB_SLA_MS,
  };
}

export function buildMultiRegionShardPayload(
  input: CreateMultiRegionShardParsed,
  tenantId: string,
  degradedMode: boolean,
): MultiRegionShardPayload {
  const replicaRegions = Array.from(new Set(input.replicaRegions)).sort();
  const evalResult = evaluateRegionRouting(
    input.homeRegion,
    input.regionProbes,
    degradedMode,
    input.dataResidencyPinned,
  );
  const routingTableDigestSha256 = computeSha256Hex({
    tenantId,
    homeRegion: input.homeRegion,
    replicaRegions,
    geoDnsDomain: input.geoDnsDomain.toLowerCase(),
    activeSelectedRegion: evalResult.activeSelectedRegion,
  });

  return {
    homeRegion: input.homeRegion,
    replicaRegions,
    topology: input.topology,
    geoDnsDomain: input.geoDnsDomain.toLowerCase(),
    dataResidencyPinned: input.dataResidencyPinned,
    routingMode: degradedMode ? "HOME_REGION_FAILOVER_ONLY" : "GEO_DNS_ACTIVE_ACTIVE",
    activeSelectedRegion: evalResult.activeSelectedRegion,
    globalP95TtfbMs: evalResult.globalP95TtfbMs,
    maxReplicationLagMs: evalResult.maxReplicationLagMs,
    withinGlobalTtfbSla: evalResult.withinGlobalTtfbSla,
    routingTableDigestSha256,
    regionProbes: input.regionProbes,
    degradedMode,
    reviewerNotes: null,
  };
}
