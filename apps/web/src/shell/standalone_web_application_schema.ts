import { z } from "zod";
import type { CoreStateRow } from "../../../../core/shared/production_kernel";

export const STANDALONE_WEB_APP_FEATURE_ID = "R04-F38" as const;
export const STANDALONE_WEB_APP_EVENT_TYPE =
  "com.vitatalent.r04.standalone_web_application.v1" as const;
export const STANDALONE_WEB_APP_EVENT_SOURCE =
  "/api/v2/rj_interview/standalone-web-application" as const;
export const STANDALONE_WEB_APP_TABLE_NAME =
  "rj_interview_web_workspace_sessions_f38" as const;

export const LCP_SLA_MS = 1200;
export const CLS_SLA_MAX = 0.05;
export const INP_SLA_MS = 100;

export const CANONICAL_ONBOARDING_STEPS = [
  "workspace_profile",
  "invite_panelists",
  "configure_rubric",
  "connect_calendar",
  "run_dry_run",
] as const;

export const DEFAULT_CORE_WEB_VITALS = {
  lcpMs: 780,
  cls: 0.02,
  inpMs: 45,
} as const;

export const ActiveRouteSchema = z.enum([
  "/lobby",
  "/session",
  "/rubrics",
  "/candidates",
  "/analytics",
]);

export const ThemeSchema = z.enum(["light", "dark", "system"]);

export const ShellModeSchema = z.enum([
  "INTERACTIVE_STANDALONE",
  "DEGRADED_READ_ONLY_BANNER",
]);

export const CoreWebVitalsSchema = z.object({
  lcpMs: z.number().finite().min(0).max(60000),
  cls: z.number().finite().min(0).max(10),
  inpMs: z.number().finite().min(0).max(60000),
});

export const CreateStandaloneWebAppSessionSchema = z.object({
  activeRoute: ActiveRouteSchema.default("/lobby"),
  theme: ThemeSchema.default("system"),
  commandPaletteEnabled: z.boolean().default(true),
  onboardingCompletedSteps: z.array(z.string().trim().min(1).max(80)).max(32).default([]),
  featureFlags: z.record(z.string().trim().min(1).max(80), z.boolean()).default({}),
  coreWebVitals: CoreWebVitalsSchema.default({ ...DEFAULT_CORE_WEB_VITALS }),
  wcagCriticalViolations: z.number().int().min(0).max(1000).default(0),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateStandaloneWebAppSessionSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  activeRoute: ActiveRouteSchema.optional(),
  theme: ThemeSchema.optional(),
  commandPaletteEnabled: z.boolean().optional(),
  onboardingCompletedSteps: z.array(z.string().trim().min(1).max(80)).max(32).optional(),
  featureFlags: z.record(z.string().trim().min(1).max(80), z.boolean()).optional(),
  coreWebVitals: CoreWebVitalsSchema.optional(),
  wcagCriticalViolations: z.number().int().min(0).max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteStandaloneWebAppSessionSchema = z.object({
  id: z.string().uuid(),
});

export type ActiveRoute = z.infer<typeof ActiveRouteSchema>;
export type Theme = z.infer<typeof ThemeSchema>;
export type ShellMode = z.infer<typeof ShellModeSchema>;
export type CoreWebVitals = z.infer<typeof CoreWebVitalsSchema>;
export type CreateStandaloneWebAppSessionInput = z.input<
  typeof CreateStandaloneWebAppSessionSchema
>;
export type CreateStandaloneWebAppSessionParsed = z.output<
  typeof CreateStandaloneWebAppSessionSchema
>;

export interface StandaloneWebAppPayload {
  activeRoute: ActiveRoute;
  theme: Theme;
  commandPaletteEnabled: boolean;
  onboardingCompletedSteps: string[];
  onboardingProgressPct: number;
  featureFlags: Record<string, boolean>;
  coreWebVitals: CoreWebVitals;
  wcagCriticalViolations: number;
  withinWebVitalsSla: boolean;
  standaloneGuaranteed: true;
  shellMode: ShellMode;
  degradedMode: boolean;
  sessionDigestSha256: string;
}

export type StandaloneWebAppRow = CoreStateRow<StandaloneWebAppPayload>;
