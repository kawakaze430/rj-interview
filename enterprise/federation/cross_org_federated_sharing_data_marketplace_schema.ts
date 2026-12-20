import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const FEDERATION_FEATURE_ID = "R04-F37" as const;
export const FEDERATION_EVENT_TYPE =
  "com.vitatalent.r04.cross_org_federated_sharing_data_marketplace.v1" as const;
export const FEDERATION_EVENT_SOURCE =
  "/api/v2/rj_interview/cross-org-federated-sharing-data-marketplace" as const;
export const FEDERATION_TABLE_NAME = "rj_interview_ecosystem_federation_links_f37" as const;
export const CAPABILITY_NEGOTIATION_SLA_MS = 50;

export const FederationCapabilitySchema = z.enum([
  "share:rubric_template",
  "share:anonymized_benchmarks",
  "share:question_pack",
  "sync:candidate_scorecard_blind",
  "marketplace:subscribe",
]);

export const FederationTrustTierSchema = z.enum([
  "BILATERAL_VERIFIED",
  "MARKETPLACE_PUBLIC_CATALOG",
  "REVOKED",
]);

export const CreateFederationLinkSchema = z.object({
  peerOrgId: z.string().trim().min(2).max(128),
  peerDomain: z.string().trim().min(3).max(160),
  trustTier: FederationTrustTierSchema.default("BILATERAL_VERIFIED"),
  localOfferedCapabilities: z.array(FederationCapabilitySchema).min(1).max(10),
  peerRequestedCapabilities: z.array(FederationCapabilitySchema).min(1).max(10),
  handshakeSignatureHex: z
    .string()
    .regex(/^[a-f0-9]{64}$/i)
    .optional(),
  blindPiiRedactionEnforced: z.boolean().default(true),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateFederationLinkSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  trustTier: FederationTrustTierSchema.optional(),
  localOfferedCapabilities: z.array(FederationCapabilitySchema).min(1).max(10).optional(),
  peerRequestedCapabilities: z.array(FederationCapabilitySchema).min(1).max(10).optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteFederationLinkSchema = z.object({
  id: z.string().uuid(),
});

export type FederationCapability = z.infer<typeof FederationCapabilitySchema>;
export type FederationTrustTier = z.infer<typeof FederationTrustTierSchema>;
export type CreateFederationLinkInput = z.input<typeof CreateFederationLinkSchema>;
export type CreateFederationLinkParsed = z.output<typeof CreateFederationLinkSchema>;

export interface FederationLinkPayload {
  peerOrgId: string;
  peerDomain: string;
  trustTier: FederationTrustTier;
  federationMode: "NEGOTIATED_ACTIVE" | "LOCAL_CATALOG_ONLY_FALLBACK";
  negotiatedCapabilities: FederationCapability[];
  rejectedCapabilities: FederationCapability[];
  blindPiiRedactionEnforced: boolean;
  handshakeDigestSha256: string;
  handshakeVerified: boolean;
  negotiationLatencyMs: number;
  withinNegotiationSla: boolean;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type FederationLinkRow = CoreStateRow<FederationLinkPayload>;
