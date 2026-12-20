import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const REGIONAL_PINNING_FEATURE_ID = "R04-F68" as const;
export const REGIONAL_PINNING_EVENT_TYPE =
  "com.vitatalent.r04.sovereign_regional_media_recording_pinning.v1" as const;
export const REGIONAL_PINNING_EVENT_SOURCE =
  "/api/v2/rj_interview/sovereign-regional-media-recording-pinning" as const;
export const REGIONAL_PINNING_TABLE_NAME = "rj_interview_regional_pinning_f68" as const;

export const SovereignRegionSchema = z.enum(["US", "EU", "IN"]);
export const ComplianceRegimeSchema = z.enum(["GDPR", "DPDP", "FEDRAMP", "STANDARD"]);

export type SovereignRegion = z.output<typeof SovereignRegionSchema>;
export type ComplianceRegime = z.output<typeof ComplianceRegimeSchema>;
export type PinningMode = "SOVEREIGN_MULTI_SERVICE_PINNED" | "LOCAL_STORE_ONLY_FALLBACK";

export const CreateRegionalPinningSchema = z.object({
  orgPolicyKey: z
    .string()
    .trim()
    .min(2)
    .max(128)
    .regex(
      /^[a-zA-Z0-9._-]+$/,
      "orgPolicyKey must contain only alphanumeric characters, dots, underscores, or hyphens",
    ),
  pinnedRegion: SovereignRegionSchema,
  turnRelayRegion: SovereignRegionSchema,
  s3BucketRegion: SovereignRegionSchema,
  postgresReplicaRegion: SovereignRegionSchema,
  crossBorderReplicationEnabled: z.boolean().default(false),
  complianceRegime: ComplianceRegimeSchema,
  simulateDegraded: z.boolean().optional(),
});

export const UpdateRegionalPinningSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  pinnedRegion: SovereignRegionSchema.optional(),
  turnRelayRegion: SovereignRegionSchema.optional(),
  s3BucketRegion: SovereignRegionSchema.optional(),
  postgresReplicaRegion: SovereignRegionSchema.optional(),
  crossBorderReplicationEnabled: z.boolean().optional(),
  complianceRegime: ComplianceRegimeSchema.optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteRegionalPinningSchema = z.object({
  id: z.string().uuid(),
});

export type CreateRegionalPinningInput = z.input<typeof CreateRegionalPinningSchema>;
export type CreateRegionalPinningParsed = z.output<typeof CreateRegionalPinningSchema>;

export interface RegionalPinningPayload {
  orgPolicyKey: string;
  pinnedRegion: SovereignRegion;
  turnRelayRegion: SovereignRegion;
  s3BucketRegion: SovereignRegion;
  postgresReplicaRegion: SovereignRegion;
  crossBorderReplicationEnabled: boolean;
  complianceRegime: ComplianceRegime;
  pinningMode: PinningMode;
  zeroCrossBorderBytesEnforced: true;
  allEndpointsPinnedToRegion: true;
  pinningPolicyDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type RegionalPinningRow = CoreStateRow<RegionalPinningPayload>;
