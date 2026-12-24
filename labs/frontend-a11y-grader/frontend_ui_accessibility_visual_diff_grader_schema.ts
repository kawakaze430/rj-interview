import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const FRONTEND_A11Y_GRADER_FEATURE_ID = "R04-F48" as const;
export const FRONTEND_A11Y_GRADER_EVENT_TYPE =
  "com.vitatalent.r04.frontend_ui_accessibility_visual_diff_grader.v1" as const;
export const FRONTEND_A11Y_GRADER_EVENT_SOURCE =
  "/api/v2/rj_interview/frontend-ui-accessibility-visual-diff-grader" as const;
export const FRONTEND_A11Y_GRADER_TABLE_NAME =
  "rj_interview_frontend_a11y_graders_f48" as const;
export const ASSERTION_SLA_MS = 6000;

export const FrontendFrameworkSchema = z.enum(["REACT", "VUE", "SVELTE", "VANILLA_CSS"]);

export const ViewportSizeSchema = z.enum(["mobile_375", "tablet_768", "desktop_1440"]);

export const AxeImpactSchema = z.enum(["critical", "serious", "moderate", "minor"]);

export const ViewportResultSchema = z.object({
  viewport: ViewportSizeSchema,
  ssimScore: z.number().min(0).max(1),
  horizontalOverflowPx: z.number().min(0),
});

export const PlaywrightAssertionSchema = z.object({
  assertionName: z.string().trim().min(1).max(200),
  passed: z.boolean(),
  durationMs: z.number().min(0),
});

export const AxeViolationSchema = z.object({
  ruleId: z.string().trim().min(1).max(120),
  impact: AxeImpactSchema,
  nodeCount: z.number().int().min(1),
});

export const CreateFrontendA11yGraderSchema = z.object({
  candidateSessionId: z.string().trim().min(1).max(128),
  framework: FrontendFrameworkSchema.default("REACT"),
  viewportResults: z.array(ViewportResultSchema).min(1).max(6),
  playwrightAssertions: z.array(PlaywrightAssertionSchema).min(1).max(50),
  axeViolations: z.array(AxeViolationSchema).max(100).default([]),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateFrontendA11yGraderSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  viewportResults: z.array(ViewportResultSchema).min(1).max(6).optional(),
  playwrightAssertions: z.array(PlaywrightAssertionSchema).min(1).max(50).optional(),
  axeViolations: z.array(AxeViolationSchema).max(100).optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteFrontendA11yGraderSchema = z.object({
  id: z.string().uuid(),
});

export type FrontendFramework = z.infer<typeof FrontendFrameworkSchema>;
export type ViewportSize = z.infer<typeof ViewportSizeSchema>;
export type AxeImpact = z.infer<typeof AxeImpactSchema>;
export type ViewportResult = z.infer<typeof ViewportResultSchema>;
export type PlaywrightAssertion = z.infer<typeof PlaywrightAssertionSchema>;
export type AxeViolation = z.infer<typeof AxeViolationSchema>;
export type CreateFrontendA11yGraderInput = z.input<typeof CreateFrontendA11yGraderSchema>;
export type CreateFrontendA11yGraderParsed = z.output<typeof CreateFrontendA11yGraderSchema>;

export interface FrontendA11yGraderPayload {
  candidateSessionId: string;
  framework: FrontendFramework;
  graderMode: "PLAYWRIGHT_AXE_PIXEL_DIFF" | "STATIC_DOM_LINT_FALLBACK";
  viewportResults: ViewportResult[];
  playwrightAssertions: PlaywrightAssertion[];
  axeViolations: AxeViolation[];
  meanSsimScore: number;
  playwrightPassRatePct: number;
  totalPlaywrightDurationMs: number;
  withinAssertionSla: boolean;
  criticalAxeViolationsCount: number;
  seriousAxeViolationsCount: number;
  wcag22AaCompliant: boolean;
  frontendCompositeScorePct: number;
  snapshotDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type FrontendA11yGraderRow = CoreStateRow<FrontendA11yGraderPayload>;
