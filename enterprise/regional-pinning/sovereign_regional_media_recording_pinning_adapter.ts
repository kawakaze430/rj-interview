import {
  computeSha256Hex,
  DomainError,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  REGIONAL_PINNING_TABLE_NAME,
  type ComplianceRegime,
  type CreateRegionalPinningParsed,
  type RegionalPinningPayload,
  type SovereignRegion,
} from "./sovereign_regional_media_recording_pinning_schema";

export interface RegionalPinningPolicyFields {
  orgPolicyKey: string;
  pinnedRegion: SovereignRegion;
  turnRelayRegion: SovereignRegion;
  s3BucketRegion: SovereignRegion;
  postgresReplicaRegion: SovereignRegion;
  crossBorderReplicationEnabled: boolean;
  complianceRegime: ComplianceRegime;
}

export function createRegionalPinningSupabaseRepository(): CoreStateRepository<RegionalPinningPayload> {
  return createSupabaseStateRepository<RegionalPinningPayload>(REGIONAL_PINNING_TABLE_NAME);
}

export function assertRegionalPinningSovereignty(fields: RegionalPinningPolicyFields): void {
  const violations: string[] = [];

  if (fields.crossBorderReplicationEnabled === true) {
    violations.push("crossBorderReplicationEnabled must be false");
  }
  if (fields.turnRelayRegion !== fields.pinnedRegion) {
    violations.push(
      `turnRelayRegion (${fields.turnRelayRegion}) does not match pinnedRegion (${fields.pinnedRegion})`,
    );
  }
  if (fields.s3BucketRegion !== fields.pinnedRegion) {
    violations.push(
      `s3BucketRegion (${fields.s3BucketRegion}) does not match pinnedRegion (${fields.pinnedRegion})`,
    );
  }
  if (fields.postgresReplicaRegion !== fields.pinnedRegion) {
    violations.push(
      `postgresReplicaRegion (${fields.postgresReplicaRegion}) does not match pinnedRegion (${fields.pinnedRegion})`,
    );
  }

  if (violations.length > 0) {
    throw new DomainError(
      "REGIONAL_PINNING_VIOLATION",
      "Sovereign regional media-recording pinning check failed (fail-closed).",
      400,
      {
        orgPolicyKey: fields.orgPolicyKey,
        pinnedRegion: fields.pinnedRegion,
        violations,
      },
    );
  }
}

export function computePinningPolicyDigestSha256(
  tenantId: string,
  fields: RegionalPinningPolicyFields,
): string {
  return computeSha256Hex({
    tenantId,
    orgPolicyKey: fields.orgPolicyKey,
    pinnedRegion: fields.pinnedRegion,
    turnRelayRegion: fields.turnRelayRegion,
    s3BucketRegion: fields.s3BucketRegion,
    postgresReplicaRegion: fields.postgresReplicaRegion,
    crossBorderReplicationEnabled: fields.crossBorderReplicationEnabled,
    complianceRegime: fields.complianceRegime,
  });
}

export function buildRegionalPinningPayload(
  input: CreateRegionalPinningParsed,
  tenantId: string,
  degradedMode: boolean,
): RegionalPinningPayload {
  const policyFields: RegionalPinningPolicyFields = {
    orgPolicyKey: input.orgPolicyKey,
    pinnedRegion: input.pinnedRegion,
    turnRelayRegion: input.turnRelayRegion,
    s3BucketRegion: input.s3BucketRegion,
    postgresReplicaRegion: input.postgresReplicaRegion,
    crossBorderReplicationEnabled: input.crossBorderReplicationEnabled,
    complianceRegime: input.complianceRegime,
  };

  assertRegionalPinningSovereignty(policyFields);

  return {
    ...policyFields,
    pinningMode: degradedMode ? "LOCAL_STORE_ONLY_FALLBACK" : "SOVEREIGN_MULTI_SERVICE_PINNED",
    zeroCrossBorderBytesEnforced: true,
    allEndpointsPinnedToRegion: true,
    pinningPolicyDigestSha256: computePinningPolicyDigestSha256(tenantId, policyFields),
    degradedMode,
    reviewerNotes: null,
  };
}
