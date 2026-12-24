import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const BIAS_AUDIT_FEATURE_ID = "R04-F45" as const;
export const BIAS_AUDIT_EVENT_TYPE =
  "com.vitatalent.r04.nyc_ll144_eu_ai_act_bias_audit_engine.v1" as const;
export const BIAS_AUDIT_EVENT_SOURCE =
  "/api/v2/rj_interview/nyc-ll144-eu-ai-act-bias-audit-engine" as const;
export const BIAS_AUDIT_TABLE_NAME = "rj_interview_bias_audit_runs_f45" as const;
export const FOUR_FIFTHS_THRESHOLD = 0.8;

export const RegulatoryRegimeSchema = z.enum(["NYC_LL144", "EU_AI_ACT_HIGH_RISK", "EEOC_UGESP"]);

export const CohortOutcomeSchema = z
  .object({
    cohortCode: z
      .string()
      .trim()
      .min(2)
      .max(64)
      .regex(/^[A-Z0-9_-]+$/i, "Cohort code must be an anonymized identifier without PII."),
    applicantsTotal: z.number().int().min(1).max(1_000_000),
    selectedCount: z.number().int().min(0).max(1_000_000),
  })
  .refine((c) => c.selectedCount <= c.applicantsTotal, {
    message: "selectedCount cannot exceed applicantsTotal.",
  });

export const CreateBiasAuditSchema = z.object({
  auditPeriodLabel: z.string().trim().min(2).max(120),
  regimes: z.array(RegulatoryRegimeSchema).min(1).max(3).default(["NYC_LL144", "EU_AI_ACT_HIGH_RISK"]),
  cohorts: z.array(CohortOutcomeSchema).min(2).max(20),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateBiasAuditSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteBiasAuditSchema = z.object({
  id: z.string().uuid(),
});

export type RegulatoryRegime = z.infer<typeof RegulatoryRegimeSchema>;
export type CohortOutcome = z.infer<typeof CohortOutcomeSchema>;
export type CreateBiasAuditInput = z.input<typeof CreateBiasAuditSchema>;
export type CreateBiasAuditParsed = z.output<typeof CreateBiasAuditSchema>;

export interface CohortAuditMetric {
  cohortCode: string;
  applicantsTotal: number;
  selectedCount: number;
  selectionRate: number;
  impactRatioVsHighest: number;
  passesFourFifthsRule: boolean;
  chiSquareVsReference: number;
  pValueApprox: number;
}

export interface BiasAuditPayload {
  auditPeriodLabel: string;
  regimes: RegulatoryRegime[];
  auditMode: "FULL_STATISTICAL_ENGINE" | "SUMMARY_ONLY_FALLBACK";
  referenceCohortCode: string;
  highestSelectionRate: number;
  lowestImpactRatio: number;
  adverseImpactDetected: boolean;
  overallChiSquare: number;
  overallDegreesOfFreedom: number;
  piiFieldsStored: 0;
  cohortMetrics: CohortAuditMetric[];
  complianceReportDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type BiasAuditRow = CoreStateRow<BiasAuditPayload>;
