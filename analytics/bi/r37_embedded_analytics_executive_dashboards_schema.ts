import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const BI_FEATURE_ID = "R04-F23" as const;
export const BI_EVENT_TYPE =
  "com.vitatalent.r04.r37_embedded_analytics_executive_dashboards.v1" as const;
export const BI_EVENT_SOURCE =
  "/api/v2/rj_interview/r37-embedded-analytics-executive-dashboards" as const;
export const BI_TABLE_NAME = "rj_interview_report_schedules_f23" as const;
export const BI_WIDGET_RENDER_SLA_MS = 250;

export const DashboardWidgetTypeSchema = z.enum([
  "funnel_conversion",
  "rubric_score_distribution",
  "interviewer_calibration",
  "time_to_hire_trend",
]);

export const ReportCadenceSchema = z.enum(["MANUAL", "DAILY", "WEEKLY", "MONTHLY"]);

export const CreateReportScheduleSchema = z.object({
  dashboardTitle: z.string().trim().min(2).max(160),
  widgets: z.array(DashboardWidgetTypeSchema).min(1).max(12),
  cadence: ReportCadenceSchema.default("WEEKLY"),
  embedTtlSeconds: z.number().int().min(60).max(3600).default(900),
  filters: z.record(z.string(), z.string()).default({}),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateReportScheduleSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  cadence: ReportCadenceSchema.optional(),
  paused: z.boolean().optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteReportScheduleSchema = z.object({
  id: z.string().uuid(),
});

export type DashboardWidgetType = z.infer<typeof DashboardWidgetTypeSchema>;
export type ReportCadence = z.infer<typeof ReportCadenceSchema>;
export type CreateReportScheduleInput = z.input<typeof CreateReportScheduleSchema>;
export type CreateReportScheduleParsed = z.output<typeof CreateReportScheduleSchema>;
export type UpdateReportScheduleInput = z.infer<typeof UpdateReportScheduleSchema>;

export interface EmbedJwtMetadata {
  algorithm: "RS256";
  token: string;
  keyId: string;
  issuedAt: string;
  expiresAt: string;
  keySource: "env_pem" | "ephemeral_rsa2048";
}

export interface ReportSchedulePayload {
  dashboardTitle: string;
  widgets: DashboardWidgetType[];
  cadence: ReportCadence;
  filters: Record<string, string>;
  embedJwt: EmbedJwtMetadata;
  widgetRenderMs: number;
  withinRenderSla: boolean;
  paused: boolean;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type ReportScheduleRow = CoreStateRow<ReportSchedulePayload>;
