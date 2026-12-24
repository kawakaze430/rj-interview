import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const SSO_SCIM_FEATURE_ID = "R04-F27" as const;
export const SSO_SCIM_EVENT_TYPE =
  "com.vitatalent.r04.sso_saml_oidc_scim_immutable_audit_log.v1" as const;
export const SSO_SCIM_EVENT_SOURCE =
  "/api/v2/rj_interview/sso-saml-oidc-scim-immutable-audit-log" as const;
export const SSO_SCIM_TABLE_NAME = "rj_interview_enterprise_scim_sync_f27" as const;
export const SCIM_PROPAGATION_SLA_MS = 50;

export const IdentityProtocolSchema = z.enum(["SAML_2_0", "OIDC", "SCIM_2_0"]);
export const RebacRelationSchema = z.enum([
  "org_admin",
  "interviewer",
  "recruiter",
  "viewer",
]);
export const ScimSyncModeSchema = z.enum([
  "ATOMIC_REBAC_PROPAGATION",
  "READ_ONLY_LOCAL_CACHE",
]);

export const ScimGroupMappingInputSchema = z.object({
  groupId: z.string().trim().min(1).max(128),
  groupName: z.string().trim().min(1).max(160),
  targetRole: RebacRelationSchema,
  memberEmails: z.array(z.string().trim().email()).min(1).max(200),
});

export const CreateSsoScimSyncSchema = z.object({
  protocol: IdentityProtocolSchema.default("SCIM_2_0"),
  idpDomain: z.string().trim().min(3).max(160),
  idpEntityId: z.string().trim().min(3).max(255),
  scimGroups: z.array(ScimGroupMappingInputSchema).min(1).max(50),
  previousAuditHashHex: z
    .string()
    .regex(/^[a-f0-9]{64}$/i)
    .optional(),
  sequenceNumber: z.number().int().min(1).default(1),
  enforceSignedAssertions: z.boolean().default(true),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateSsoScimSyncSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  scimGroups: z.array(ScimGroupMappingInputSchema).min(1).max(50).optional(),
  enforceSignedAssertions: z.boolean().optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteSsoScimSyncSchema = z.object({
  id: z.string().uuid(),
});

export type IdentityProtocol = z.infer<typeof IdentityProtocolSchema>;
export type RebacRelation = z.infer<typeof RebacRelationSchema>;
export type ScimSyncMode = z.infer<typeof ScimSyncModeSchema>;
export type ScimGroupMappingInput = z.infer<typeof ScimGroupMappingInputSchema>;
export type CreateSsoScimSyncInput = z.input<typeof CreateSsoScimSyncSchema>;
export type CreateSsoScimSyncParsed = z.output<typeof CreateSsoScimSyncSchema>;

export interface RebacTupleRecord {
  namespace: "organization";
  objectId: string;
  relation: RebacRelation;
  subjectHashSha256: string;
  sourceGroupId: string;
  tupleDigestHex: string;
}

export interface ImmutableAuditChainEntry {
  sequenceNumber: number;
  previousHashHex: string;
  entryHashHex: string;
  recordedAt: string;
}

export interface SsoScimSyncPayload {
  protocol: IdentityProtocol;
  idpDomain: string;
  idpEntityId: string;
  enforceSignedAssertions: boolean;
  syncMode: ScimSyncMode;
  groupCount: number;
  tupleCount: number;
  rebacTuples: RebacTupleRecord[];
  auditChain: ImmutableAuditChainEntry;
  propagationLatencyMs: number;
  withinPropagationSla: boolean;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type SsoScimSyncRow = CoreStateRow<SsoScimSyncPayload>;
