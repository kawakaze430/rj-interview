import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const MULTI_REGION_FEATURE_ID = "R04-F36" as const;
export const MULTI_REGION_EVENT_TYPE =
  "com.vitatalent.r04.active_active_multi_region_geo_replication.v1" as const;
export const MULTI_REGION_EVENT_SOURCE =
  "/api/v2/rj_interview/active-active-multi-region-geo-replication" as const;
export const MULTI_REGION_TABLE_NAME = "rj_interview_regional_shard_directory_f36" as const;
export const GLOBAL_TTFB_SLA_MS = 80;

export const CloudRegionSchema = z.enum([
  "us-east-1",
  "us-west-2",
  "eu-central-1",
  "ap-south-1",
  "ap-northeast-1",
]);

export const ReplicationTopologySchema = z.enum([
  "ACTIVE_ACTIVE_CRDT",
  "HOME_REGION_PRIMARY_FAILOVER",
]);

export const RegionProbeSchema = z.object({
  region: CloudRegionSchema,
  ttfbMs: z.number().min(1).max(2000),
  healthy: z.boolean().default(true),
  replicationLagMs: z.number().min(0).max(60000).default(12),
});

export const CreateMultiRegionShardSchema = z.object({
  homeRegion: CloudRegionSchema,
  replicaRegions: z.array(CloudRegionSchema).min(1).max(5),
  topology: ReplicationTopologySchema.default("ACTIVE_ACTIVE_CRDT"),
  geoDnsDomain: z.string().trim().min(3).max(160),
  dataResidencyPinned: z.boolean().default(true),
  regionProbes: z.array(RegionProbeSchema).min(1).max(5),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateMultiRegionShardSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  homeRegion: CloudRegionSchema.optional(),
  regionProbes: z.array(RegionProbeSchema).min(1).max(5).optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteMultiRegionShardSchema = z.object({
  id: z.string().uuid(),
});

export type CloudRegion = z.infer<typeof CloudRegionSchema>;
export type ReplicationTopology = z.infer<typeof ReplicationTopologySchema>;
export type RegionProbe = z.infer<typeof RegionProbeSchema>;
export type CreateMultiRegionShardInput = z.input<typeof CreateMultiRegionShardSchema>;
export type CreateMultiRegionShardParsed = z.output<typeof CreateMultiRegionShardSchema>;

export interface MultiRegionShardPayload {
  homeRegion: CloudRegion;
  replicaRegions: CloudRegion[];
  topology: ReplicationTopology;
  geoDnsDomain: string;
  dataResidencyPinned: boolean;
  routingMode: "GEO_DNS_ACTIVE_ACTIVE" | "HOME_REGION_FAILOVER_ONLY";
  activeSelectedRegion: CloudRegion;
  globalP95TtfbMs: number;
  maxReplicationLagMs: number;
  withinGlobalTtfbSla: boolean;
  routingTableDigestSha256: string;
  regionProbes: RegionProbe[];
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type MultiRegionShardRow = CoreStateRow<MultiRegionShardPayload>;
