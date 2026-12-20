import { z } from "zod";

export const FEATURE_ID = "R04-F19" as const;
export const EVENT_TYPE =
  "com.vitatalent.r04.zero_friction_importer_interactive_templates.v1" as const;
export const EVENT_SOURCE =
  "/api/v2/rj_interview/zero-friction-importer-interactive-templates" as const;
export const TABLE_NAME = "rj_interview_onboarding_progress_f19" as const;
export const LCP_BUDGET_MS = 1200 as const;

export const ImportFormatSchema = z.enum(["csv", "json", "markdown"]);
export type ImportFormat = z.infer<typeof ImportFormatSchema>;

export const OnboardingStageSchema = z.enum([
  "DRAFT",
  "VALIDATED",
  "IMPORTED",
  "PUBLISHED",
]);
export type OnboardingStage = z.infer<typeof OnboardingStageSchema>;

export const TemplatePresetSchema = z.enum([
  "custom",
  "frontend_system_design",
  "backend_distributed_systems",
  "behavioral_star_leadership",
  "product_case_study",
]);
export type TemplatePreset = z.infer<typeof TemplatePresetSchema>;

export const DifficultyLevelSchema = z.enum([
  "junior",
  "mid",
  "senior",
  "staff",
]);
export type DifficultyLevel = z.infer<typeof DifficultyLevelSchema>;

export const ALLOWED_STAGE_TRANSITIONS: Record<
  OnboardingStage,
  readonly OnboardingStage[]
> = {
  DRAFT: ["DRAFT", "VALIDATED"],
  VALIDATED: ["DRAFT", "VALIDATED", "IMPORTED"],
  IMPORTED: ["VALIDATED", "IMPORTED", "PUBLISHED"],
  PUBLISHED: ["PUBLISHED"],
};

export const NormalizedTemplateItemSchema = z.object({
  id: z.string().min(1).max(128),
  prompt: z.string().min(1).max(2000),
  competency: z.string().min(1).max(128),
  weight: z.number().min(0.1).max(10),
  maxScore: z.number().int().min(1).max(10),
  rubricAnchors: z.array(z.string().min(1).max(500)).min(1).max(10),
  timeboxMinutes: z.number().int().min(1).max(120),
  difficulty: DifficultyLevelSchema,
});
export type NormalizedTemplateItem = z.infer<
  typeof NormalizedTemplateItemSchema
>;

export const ValidationDiagnosticSchema = z.object({
  severity: z.enum(["warning", "info"]),
  code: z.string().min(1).max(64),
  message: z.string().min(1).max(500),
  lineNumber: z.number().int().min(1).optional(),
});
export type ValidationDiagnostic = z.infer<typeof ValidationDiagnosticSchema>;

export const ProgressiveDisclosureStateSchema = z.object({
  currentStepIndex: z.number().int().min(0).max(3),
  completedSteps: z.array(OnboardingStageSchema),
  revealedPanels: z.array(z.string().min(1).max(64)),
  nextRecommendedAction: z.string().min(1).max(200),
  completionPercent: z.number().int().min(0).max(100),
});
export type ProgressiveDisclosureState = z.infer<
  typeof ProgressiveDisclosureStateSchema
>;

export const OnboardingTemplatePayloadSchema = z.object({
  featureId: z.literal(FEATURE_ID),
  templateName: z.string().min(1).max(160),
  roleTitle: z.string().min(1).max(120),
  preset: TemplatePresetSchema,
  sourceFormat: ImportFormatSchema,
  stage: OnboardingStageSchema,
  normalizedItems: z.array(NormalizedTemplateItemSchema).min(1).max(100),
  itemCount: z.number().int().min(1).max(100),
  totalWeight: z.number().positive(),
  sourceContentSha256: z.string().length(64),
  diagnostics: z.array(ValidationDiagnosticSchema),
  progressiveDisclosure: ProgressiveDisclosureStateSchema,
  estimatedLcpMs: z.number().int().nonnegative(),
  withinLcpBudget: z.boolean(),
  lcpBudgetMs: z.number().int().positive(),
  degradedFallback: z.boolean(),
  degradedReason: z.string().max(240).nullable(),
});
export type OnboardingTemplatePayload = z.infer<
  typeof OnboardingTemplatePayloadSchema
>;

export const GetOnboardingTemplateQuerySchema = z.object({
  id: z.string().min(1).max(128).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export type GetOnboardingTemplateQuery = z.infer<
  typeof GetOnboardingTemplateQuerySchema
>;

export const CreateOnboardingTemplateInputSchema = z.object({
  templateName: z.string().trim().min(2).max(160),
  roleTitle: z.string().trim().min(2).max(120).default("Software Engineer"),
  preset: TemplatePresetSchema.default("custom"),
  sourceFormat: ImportFormatSchema.default("json"),
  importContent: z.string().max(100_000).optional(),
  initialStage: z.enum(["DRAFT", "VALIDATED"]).default("DRAFT"),
  simulateDegraded: z.boolean().default(false),
});
export type CreateOnboardingTemplateInput = z.infer<
  typeof CreateOnboardingTemplateInputSchema
>;

export const PatchOnboardingTemplateInputSchema = z.object({
  id: z.string().trim().min(1).max(128),
  expectedVersion: z.number().int().min(1),
  templateName: z.string().trim().min(2).max(160).optional(),
  roleTitle: z.string().trim().min(2).max(120).optional(),
  sourceFormat: ImportFormatSchema.optional(),
  importContent: z.string().max(100_000).optional(),
  targetStage: OnboardingStageSchema.optional(),
  simulateDegraded: z.boolean().default(false),
});
export type PatchOnboardingTemplateInput = z.infer<
  typeof PatchOnboardingTemplateInputSchema
>;

export const DeleteOnboardingTemplateQuerySchema = z.object({
  id: z.string().trim().min(1).max(128),
});
export type DeleteOnboardingTemplateQuery = z.infer<
  typeof DeleteOnboardingTemplateQuerySchema
>;
