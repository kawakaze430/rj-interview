import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const API_DESIGN_STUDIO_FEATURE_ID = "R04-F72" as const;
export const API_DESIGN_STUDIO_EVENT_TYPE =
  "com.vitatalent.r04.live_api_design_contract_review_studio.v1" as const;
export const API_DESIGN_STUDIO_EVENT_SOURCE =
  "/api/v2/rj_interview/live-api-design-contract-review-studio" as const;
export const API_DESIGN_STUDIO_TABLE_NAME = "rj_interview_api_design_studio_f72" as const;
export const API_LINT_SLA_MS = 150;

export const API_CONTRACT_CRITERIA = [
  "versioning",
  "pagination",
  "idempotency",
  "error_envelope",
  "auth_security",
  "rate_limiting",
  "input_validation",
  "resource_naming",
  "http_semantics",
  "documentation",
  "observability_trace",
  "backward_compatibility",
] as const;

export type ApiContractCriterion = (typeof API_CONTRACT_CRITERIA)[number];

export const ApiSpecFormatSchema = z.enum(["OPENAPI_3_1", "GRAPHQL"]);

export const MockClientTestSchema = z.object({
  testId: z.string().trim().min(1).max(128),
  endpointOrField: z.string().trim().min(1).max(256),
  expectedStatusOrType: z.string().trim().min(1).max(128),
  passed: z.boolean(),
});

export const CreateApiDesignStudioSchema = z.object({
  candidateSessionId: z.string().trim().min(1).max(128),
  scenarioTitle: z.string().trim().min(1).max(160),
  specFormat: ApiSpecFormatSchema,
  schemaContent: z.string().min(10).max(65536),
  mockClientTests: z.array(MockClientTestSchema).min(1).max(100),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateApiDesignStudioSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  schemaContent: z.string().min(10).max(65536).optional(),
  mockClientTests: z.array(MockClientTestSchema).min(1).max(100).optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteApiDesignStudioSchema = z.object({
  id: z.string().uuid(),
});

export type ApiSpecFormat = z.infer<typeof ApiSpecFormatSchema>;
export type MockClientTest = z.infer<typeof MockClientTestSchema>;
export type CreateApiDesignStudioInput = z.input<typeof CreateApiDesignStudioSchema>;
export type CreateApiDesignStudioParsed = z.output<typeof CreateApiDesignStudioSchema>;

export interface ApiCriterionResult {
  criterion: ApiContractCriterion;
  passed: boolean;
  finding: string;
}

export interface ApiDesignStudioPayload {
  candidateSessionId: string;
  scenarioTitle: string;
  specFormat: ApiSpecFormat;
  linterMode: "LIVE_CONTRACT_LINTER" | "STATIC_FALLBACK_LINTER";
  schemaContent: string;
  mockClientTests: MockClientTest[];
  criteriaPassedCount: number;
  criteriaResults: ApiCriterionResult[];
  lintLatencyMs: number;
  withinLintSla: boolean;
  mockTestPassRatePct: number;
  architecturalScorePct: number;
  schemaDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type ApiDesignStudioRow = CoreStateRow<ApiDesignStudioPayload>;
