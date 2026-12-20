import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  SCIM_PROPAGATION_SLA_MS,
  SSO_SCIM_TABLE_NAME,
  type CreateSsoScimSyncParsed,
  type ImmutableAuditChainEntry,
  type RebacTupleRecord,
  type ScimGroupMappingInput,
  type SsoScimSyncPayload,
} from "./sso_saml_oidc_scim_immutable_audit_log_schema";

const GENESIS_AUDIT_HASH_HEX = "0".repeat(64);

export function createSsoScimSupabaseRepository(): CoreStateRepository<SsoScimSyncPayload> {
  return createSupabaseStateRepository<SsoScimSyncPayload>(SSO_SCIM_TABLE_NAME);
}

export function mapScimGroupsToRebacTuples(
  tenantId: string,
  groups: ScimGroupMappingInput[],
): RebacTupleRecord[] {
  const seen = new Set<string>();
  const tuples: RebacTupleRecord[] = [];

  for (const group of groups) {
    for (const email of group.memberEmails) {
      const normalizedEmail = email.trim().toLowerCase();
      const subjectHashSha256 = computeSha256Hex({
        tenantId,
        subjectEmail: normalizedEmail,
      });
      const dedupeKey = `${tenantId}:${group.targetRole}:${subjectHashSha256}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      const tupleDigestHex = computeSha256Hex({
        namespace: "organization",
        objectId: tenantId,
        relation: group.targetRole,
        subjectHashSha256,
        sourceGroupId: group.groupId,
      });

      tuples.push({
        namespace: "organization",
        objectId: tenantId,
        relation: group.targetRole,
        subjectHashSha256,
        sourceGroupId: group.groupId,
        tupleDigestHex,
      });
    }
  }

  return tuples;
}

export function buildAuditChainEntry(params: {
  tenantId: string;
  protocol: string;
  idpEntityId: string;
  sequenceNumber: number;
  previousHashHex?: string;
  tupleDigests: string[];
  degradedMode: boolean;
}): ImmutableAuditChainEntry {
  const previousHashHex = (params.previousHashHex ?? GENESIS_AUDIT_HASH_HEX).toLowerCase();
  const recordedAt = new Date().toISOString();
  const entryHashHex = computeSha256Hex({
    tenantId: params.tenantId,
    protocol: params.protocol,
    idpEntityId: params.idpEntityId,
    sequenceNumber: params.sequenceNumber,
    previousHashHex,
    tupleDigests: params.tupleDigests,
    degradedMode: params.degradedMode,
    recordedAt,
  });

  return {
    sequenceNumber: params.sequenceNumber,
    previousHashHex,
    entryHashHex,
    recordedAt,
  };
}

export function buildSsoScimSyncPayload(
  input: CreateSsoScimSyncParsed,
  tenantId: string,
  degradedMode: boolean,
): SsoScimSyncPayload {
  const startNs = process.hrtime.bigint();
  const rebacTuples = degradedMode
    ? []
    : mapScimGroupsToRebacTuples(tenantId, input.scimGroups);

  const auditChain = buildAuditChainEntry({
    tenantId,
    protocol: input.protocol,
    idpEntityId: input.idpEntityId,
    sequenceNumber: input.sequenceNumber,
    previousHashHex: input.previousAuditHashHex,
    tupleDigests: rebacTuples.map((t) => t.tupleDigestHex),
    degradedMode,
  });

  const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
  const propagationLatencyMs = Math.max(0.01, Number(elapsedMs.toFixed(3)));

  return {
    protocol: input.protocol,
    idpDomain: input.idpDomain.toLowerCase(),
    idpEntityId: input.idpEntityId,
    enforceSignedAssertions: input.enforceSignedAssertions,
    syncMode: degradedMode ? "READ_ONLY_LOCAL_CACHE" : "ATOMIC_REBAC_PROPAGATION",
    groupCount: input.scimGroups.length,
    tupleCount: rebacTuples.length,
    rebacTuples,
    auditChain,
    propagationLatencyMs,
    withinPropagationSla: propagationLatencyMs < SCIM_PROPAGATION_SLA_MS,
    degradedMode,
    reviewerNotes: null,
  };
}
