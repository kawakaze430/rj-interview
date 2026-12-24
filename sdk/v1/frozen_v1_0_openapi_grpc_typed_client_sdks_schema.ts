import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const SDK_FEATURE_ID = "R04-F16" as const;
export const SDK_EVENT_TYPE =
  "com.vitatalent.r04.frozen_v1_0_openapi_grpc_typed_client_sdks.v1" as const;
export const SDK_EVENT_SOURCE =
  "/api/v2/rj_interview/frozen-v1-0-openapi-grpc-typed-client-sdks" as const;
export const SDK_TABLE_NAME = "rj_interview_api_key_grants_f16" as const;
export const SDK_GATEWAY_SLA_MS = 15;

export const SdkTargetLanguageSchema = z.enum([
  "typescript",
  "python",
  "go",
  "grpc_proto",
]);

export const ApiGrantScopeSchema = z.enum([
  "interviews:read",
  "interviews:write",
  "sessions:read",
  "sessions:write",
  "rubrics:read",
  "reports:read",
]);

export const CreateSdkGrantSchema = z.object({
  grantName: z.string().trim().min(2).max(120),
  contractVersion: z.string().trim().regex(/^v\d+\.\d+(\.\d+)?$/).default("v1.0.0"),
  targetLanguages: z.array(SdkTargetLanguageSchema).min(1).max(4),
  scopes: z.array(ApiGrantScopeSchema).min(1).max(6),
  endpointPaths: z.array(z.string().trim().min(1).max(200)).min(1).max(50),
  expiresInDays: z.number().int().min(1).max(365).default(90),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateSdkGrantSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  revoked: z.boolean().optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteSdkGrantSchema = z.object({
  id: z.string().uuid(),
});

export type SdkTargetLanguage = z.infer<typeof SdkTargetLanguageSchema>;
export type ApiGrantScope = z.infer<typeof ApiGrantScopeSchema>;
export type CreateSdkGrantInput = z.input<typeof CreateSdkGrantSchema>;
export type CreateSdkGrantParsed = z.output<typeof CreateSdkGrantSchema>;
export type UpdateSdkGrantInput = z.infer<typeof UpdateSdkGrantSchema>;

export interface GeneratedSdkArtifact {
  language: SdkTargetLanguage;
  packageName: string;
  artifactDigestSha256: string;
  frozen: boolean;
}

export interface SdkGrantPayload {
  grantName: string;
  contractVersion: string;
  scopes: ApiGrantScope[];
  endpointPaths: string[];
  openApiSchemaHashSha256: string;
  grpcProtoHashSha256: string;
  artifacts: GeneratedSdkArtifact[];
  gatewayValidationMs: number;
  withinSlaBudget: boolean;
  revoked: boolean;
  revokedAt: string | null;
  expiresAt: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type SdkGrantRow = CoreStateRow<SdkGrantPayload>;
