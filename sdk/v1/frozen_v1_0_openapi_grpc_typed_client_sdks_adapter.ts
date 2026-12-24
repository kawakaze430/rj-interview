import { computeSha256Hex, type CoreStateRepository } from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  SDK_GATEWAY_SLA_MS,
  SDK_TABLE_NAME,
  type CreateSdkGrantParsed,
  type GeneratedSdkArtifact,
  type SdkGrantPayload,
} from "./frozen_v1_0_openapi_grpc_typed_client_sdks_schema";

export function createSdkGrantSupabaseRepository(): CoreStateRepository<SdkGrantPayload> {
  return createSupabaseStateRepository<SdkGrantPayload>(SDK_TABLE_NAME);
}

export function buildSdkGrantArtifacts(
  input: CreateSdkGrantParsed,
  tenantId: string,
  degradedMode: boolean,
): Omit<SdkGrantPayload, "revoked" | "revokedAt" | "reviewerNotes"> {
  const startedAt = performance.now();
  const canonicalPaths = [...new Set(input.endpointPaths)].sort();
  const canonicalScopes = [...new Set(input.scopes)].sort();

  const openApiSchemaHashSha256 = computeSha256Hex({
    contractVersion: input.contractVersion,
    paths: canonicalPaths,
    scopes: canonicalScopes,
    openapi: "3.1.0",
  });

  const grpcProtoHashSha256 = computeSha256Hex({
    contractVersion: input.contractVersion,
    syntax: "proto3",
    package: "vitatalent.rj_interview.v1",
    services: canonicalPaths,
  });

  const artifacts: GeneratedSdkArtifact[] = input.targetLanguages.map((language) => ({
    language,
    packageName: `@vitatalent/rj-interview-sdk-${language.replaceAll("_", "-")}`,
    artifactDigestSha256: computeSha256Hex({
      tenantId,
      language,
      contractVersion: input.contractVersion,
      openApiSchemaHashSha256,
      grpcProtoHashSha256,
    }),
    frozen: !degradedMode,
  }));

  const gatewayValidationMs = Number((performance.now() - startedAt).toFixed(3));
  const expiresAt = new Date(
    Date.now() + input.expiresInDays * 24 * 60 * 60 * 1000,
  ).toISOString();

  return {
    grantName: input.grantName,
    contractVersion: input.contractVersion,
    scopes: canonicalScopes,
    endpointPaths: canonicalPaths,
    openApiSchemaHashSha256,
    grpcProtoHashSha256,
    artifacts,
    gatewayValidationMs,
    withinSlaBudget: gatewayValidationMs < SDK_GATEWAY_SLA_MS,
    expiresAt,
    degradedMode,
  };
}
