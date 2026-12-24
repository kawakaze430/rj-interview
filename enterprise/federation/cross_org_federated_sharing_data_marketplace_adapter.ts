import crypto from "node:crypto";
import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  CAPABILITY_NEGOTIATION_SLA_MS,
  FEDERATION_TABLE_NAME,
  type CreateFederationLinkParsed,
  type FederationCapability,
  type FederationLinkPayload,
} from "./cross_org_federated_sharing_data_marketplace_schema";

export function createFederationSupabaseRepository(): CoreStateRepository<FederationLinkPayload> {
  return createSupabaseStateRepository<FederationLinkPayload>(FEDERATION_TABLE_NAME);
}

export function negotiateCapabilities(
  localOffered: FederationCapability[],
  peerRequested: FederationCapability[],
): {
  negotiated: FederationCapability[];
  rejected: FederationCapability[];
} {
  const offeredSet = new Set<FederationCapability>(localOffered);
  const uniqueRequested = Array.from(new Set(peerRequested));
  const negotiated: FederationCapability[] = [];
  const rejected: FederationCapability[] = [];

  for (const cap of uniqueRequested) {
    if (offeredSet.has(cap)) {
      negotiated.push(cap);
    } else {
      rejected.push(cap);
    }
  }
  return { negotiated, rejected };
}

export function signFederationHandshake(canonicalHandshake: string, secret: string): string {
  return crypto
    .createHmac("sha256", secret)
    .update(canonicalHandshake, "utf8")
    .digest("hex");
}

export function verifyFederationHandshake(
  canonicalHandshake: string,
  providedHex?: string,
): boolean {
  const secret = process.env.FEDERATION_HANDSHAKE_SECRET?.trim();
  if (!secret || !providedHex) return false;
  const expectedHex = signFederationHandshake(canonicalHandshake, secret);
  const a = Buffer.from(expectedHex, "hex");
  const b = Buffer.from(providedHex.toLowerCase(), "hex");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function buildFederationLinkPayload(
  input: CreateFederationLinkParsed,
  tenantId: string,
  degradedMode: boolean,
): FederationLinkPayload {
  const startNs = process.hrtime.bigint();
  const { negotiated, rejected } = negotiateCapabilities(
    input.localOfferedCapabilities,
    input.peerRequestedCapabilities,
  );
  const canonicalHandshake = `${tenantId}|${input.peerOrgId}|${input.peerDomain.toLowerCase()}|${input.trustTier}|${[...negotiated].sort().join(",")}`;
  const handshakeDigestSha256 = computeSha256Hex(canonicalHandshake);
  const handshakeVerified = degradedMode
    ? false
    : verifyFederationHandshake(canonicalHandshake, input.handshakeSignatureHex);

  const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
  const negotiationLatencyMs = Math.max(0.01, Number(elapsedMs.toFixed(3)));

  return {
    peerOrgId: input.peerOrgId,
    peerDomain: input.peerDomain.toLowerCase(),
    trustTier: input.trustTier,
    federationMode: degradedMode ? "LOCAL_CATALOG_ONLY_FALLBACK" : "NEGOTIATED_ACTIVE",
    negotiatedCapabilities: degradedMode ? [] : negotiated,
    rejectedCapabilities: degradedMode ? input.peerRequestedCapabilities : rejected,
    blindPiiRedactionEnforced: input.blindPiiRedactionEnforced,
    handshakeDigestSha256,
    handshakeVerified,
    negotiationLatencyMs,
    withinNegotiationSla: negotiationLatencyMs < CAPABILITY_NEGOTIATION_SLA_MS,
    degradedMode,
    reviewerNotes: null,
  };
}
