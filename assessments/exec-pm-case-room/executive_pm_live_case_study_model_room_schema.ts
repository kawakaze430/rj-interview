import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const EXEC_PM_CASE_ROOM_FEATURE_ID = "R04-F53" as const;
export const EXEC_PM_CASE_ROOM_EVENT_TYPE =
  "com.vitatalent.r04.executive_pm_live_case_study_model_room.v1" as const;
export const EXEC_PM_CASE_ROOM_EVENT_SOURCE =
  "/api/v2/rj_interview/executive-pm-live-case-study-model-room" as const;
export const EXEC_PM_CASE_ROOM_TABLE_NAME = "rj_interview_exec_pm_case_rooms_f53" as const;
export const PROBE_SLA_MS = 1500;

export const CaseTypeSchema = z.enum([
  "GTM_MODEL",
  "UNIT_ECONOMICS",
  "PRICING_STRATEGY",
  "M_AND_A_CASE",
]);

export const RoomModeSchema = z.enum([
  "LIVE_SPREADSHEET_MODEL_ROOM",
  "STATIC_SHEET_AUDIT_FALLBACK",
]);

export const ModelCellSchema = z.object({
  cellRef: z.string().trim().min(1).max(32),
  label: z.string().trim().min(1).max(160),
  formula: z.string().trim().max(500).optional(),
  numericValue: z.number().finite(),
  isOutputCell: z.boolean(),
  dependsOn: z.array(z.string().trim().min(1).max(32)).max(50).optional(),
});

export const CreateExecPmCaseRoomSchema = z.object({
  candidateSessionId: z.string().trim().min(1).max(128),
  caseType: CaseTypeSchema.default("UNIT_ECONOMICS"),
  cells: z.array(ModelCellSchema).min(1).max(200),
  cacUsd: z.number().finite().positive(),
  ltvUsd: z.number().finite().min(0),
  monthlyGrossMarginUsd: z.number().finite().positive(),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateExecPmCaseRoomSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  cells: z.array(ModelCellSchema).min(1).max(200).optional(),
  cacUsd: z.number().finite().positive().optional(),
  ltvUsd: z.number().finite().min(0).optional(),
  monthlyGrossMarginUsd: z.number().finite().positive().optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteExecPmCaseRoomSchema = z.object({
  id: z.string().uuid(),
});

export type CaseType = z.infer<typeof CaseTypeSchema>;
export type RoomMode = z.infer<typeof RoomModeSchema>;
export type ModelCell = z.infer<typeof ModelCellSchema>;
export type CreateExecPmCaseRoomInput = z.input<typeof CreateExecPmCaseRoomSchema>;
export type CreateExecPmCaseRoomParsed = z.output<typeof CreateExecPmCaseRoomSchema>;

export interface ExecPmCaseRoomPayload {
  candidateSessionId: string;
  caseType: CaseType;
  roomMode: RoomMode;
  cells: ModelCell[];
  cellsTotal: number;
  outputCellsTotal: number;
  hardcodedOutputCellsCount: number;
  circularReferenceDetected: boolean;
  formulaIntegrityScorePct: number;
  cacUsd: number;
  ltvUsd: number;
  monthlyGrossMarginUsd: number;
  ltvToCacRatio: number;
  cacPaybackMonths: number;
  probeLatencyMs: number;
  withinProbeSla: boolean;
  modelDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type ExecPmCaseRoomRow = CoreStateRow<ExecPmCaseRoomPayload>;
