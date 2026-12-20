import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const ML_NOTEBOOK_HARNESS_FEATURE_ID = "R04-F47" as const;
export const ML_NOTEBOOK_HARNESS_EVENT_TYPE =
  "com.vitatalent.r04.data_science_ml_notebook_evaluation_harness.v1" as const;
export const ML_NOTEBOOK_HARNESS_EVENT_SOURCE =
  "/api/v2/rj_interview/data-science-ml-notebook-evaluation-harness" as const;
export const ML_NOTEBOOK_HARNESS_TABLE_NAME = "rj_interview_ml_notebook_evals_f47" as const;
export const HOLDOUT_GRADE_SLA_MS = 15000;
export const DATA_LEAKAGE_PENALTY_POINTS = 40;
export const DEFAULT_FORBIDDEN_LEAK_COLUMNS: readonly string[] = [
  "target_label",
  "post_outcome_ts",
];

export const NotebookRuntimeSchema = z.enum(["JUPYTER", "MARIMO"]);

export const HoldoutPredictionSchema = z.object({
  yTrue: z.number().finite(),
  yPred: z.number().finite(),
});

export const CreateMlNotebookHarnessSchema = z.object({
  candidateSessionId: z.string().trim().min(1).max(128),
  notebookRuntime: NotebookRuntimeSchema.default("JUPYTER"),
  deterministicSeed: z.number().int().default(42),
  featureColumnsUsed: z.array(z.string().trim().min(1).max(128)).min(1).max(500),
  forbiddenLeakColumns: z
    .array(z.string().trim().min(1).max(128))
    .max(200)
    .default([...DEFAULT_FORBIDDEN_LEAK_COLUMNS]),
  holdoutPredictions: z.array(HoldoutPredictionSchema).min(2).max(1000),
  sqlQueriesPassed: z.number().int().min(0).default(0),
  sqlQueriesTotal: z.number().int().min(0).default(0),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateMlNotebookHarnessSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  notebookRuntime: NotebookRuntimeSchema.optional(),
  deterministicSeed: z.number().int().optional(),
  featureColumnsUsed: z.array(z.string().trim().min(1).max(128)).min(1).max(500).optional(),
  forbiddenLeakColumns: z.array(z.string().trim().min(1).max(128)).max(200).optional(),
  holdoutPredictions: z.array(HoldoutPredictionSchema).min(2).max(1000).optional(),
  sqlQueriesPassed: z.number().int().min(0).optional(),
  sqlQueriesTotal: z.number().int().min(0).optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteMlNotebookHarnessSchema = z.object({
  id: z.string().uuid(),
});

export type NotebookRuntime = z.infer<typeof NotebookRuntimeSchema>;
export type HoldoutPrediction = z.infer<typeof HoldoutPredictionSchema>;
export type CreateMlNotebookHarnessInput = z.input<typeof CreateMlNotebookHarnessSchema>;
export type CreateMlNotebookHarnessParsed = z.output<typeof CreateMlNotebookHarnessSchema>;

export type HarnessMode = "SANDBOXED_KERNEL_EXECUTION" | "STATIC_AST_CHECK_FALLBACK";

export interface MlNotebookHarnessPayload {
  candidateSessionId: string;
  notebookRuntime: NotebookRuntime;
  deterministicSeed: number;
  harnessMode: HarnessMode;
  featureColumnsUsed: string[];
  forbiddenLeakColumns: string[];
  leakedColumnsDetected: string[];
  dataLeakageDetected: boolean;
  holdoutPredictions: HoldoutPrediction[];
  rmse: number;
  rocAuc: number | null;
  sqlQueriesPassed: number;
  sqlQueriesTotal: number;
  overallScorePct: number;
  holdoutGradeLatencyMs: number;
  withinHoldoutSla: boolean;
  notebookDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type MlNotebookHarnessRow = CoreStateRow<MlNotebookHarnessPayload>;
