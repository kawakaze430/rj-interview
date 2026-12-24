import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  EXEC_PM_CASE_ROOM_TABLE_NAME,
  PROBE_SLA_MS,
  type CreateExecPmCaseRoomParsed,
  type ExecPmCaseRoomPayload,
  type ModelCell,
} from "./executive_pm_live_case_study_model_room_schema";

export function createExecPmCaseRoomSupabaseRepository(): CoreStateRepository<ExecPmCaseRoomPayload> {
  return createSupabaseStateRepository<ExecPmCaseRoomPayload>(EXEC_PM_CASE_ROOM_TABLE_NAME);
}

export function detectCircularReferences(cells: ModelCell[]): boolean {
  const adjacency = new Map<string, string[]>();
  const knownRefs = new Set<string>();

  for (const cell of cells) {
    const ref = cell.cellRef.toUpperCase();
    knownRefs.add(ref);
    const deps = (cell.dependsOn ?? []).map((dep) => dep.toUpperCase());
    adjacency.set(ref, deps);
  }

  // 0 = unvisited, 1 = visiting (active DFS stack), 2 = fully explored
  const color = new Map<string, number>();

  function dfs(node: string): boolean {
    color.set(node, 1);
    const deps = adjacency.get(node) ?? [];
    for (const dep of deps) {
      if (!knownRefs.has(dep)) continue;
      const depColor = color.get(dep) ?? 0;
      if (depColor === 1) return true;
      if (depColor === 0 && dfs(dep)) return true;
    }
    color.set(node, 2);
    return false;
  }

  for (const ref of knownRefs) {
    if ((color.get(ref) ?? 0) === 0 && dfs(ref)) {
      return true;
    }
  }

  return false;
}

export interface ModelAuditResult {
  cellsTotal: number;
  outputCellsTotal: number;
  hardcodedOutputCellsCount: number;
  circularReferenceDetected: boolean;
  formulaIntegrityScorePct: number;
  ltvToCacRatio: number;
  cacPaybackMonths: number;
  probeLatencyMs: number;
  withinProbeSla: boolean;
}

export function auditExecPmModel(
  cells: ModelCell[],
  cacUsd: number,
  ltvUsd: number,
  monthlyGrossMarginUsd: number,
): ModelAuditResult {
  const startedAt = performance.now();

  const circularReferenceDetected = detectCircularReferences(cells);
  const cellsTotal = cells.length;
  const outputCells = cells.filter((cell) => cell.isOutputCell);
  const outputCellsTotal = outputCells.length;
  const hardcodedOutputCellsCount = outputCells.filter((cell) => {
    const formula = cell.formula?.trim() ?? "";
    return !formula.startsWith("=");
  }).length;

  const formulaIntegrityScorePct =
    outputCellsTotal === 0
      ? 100
      : Number(
          (((outputCellsTotal - hardcodedOutputCellsCount) / outputCellsTotal) * 100).toFixed(2),
        );

  const ltvToCacRatio = Number((ltvUsd / cacUsd).toFixed(4));
  const cacPaybackMonths = Number((cacUsd / monthlyGrossMarginUsd).toFixed(4));
  const probeLatencyMs = Number(Math.max(0, performance.now() - startedAt).toFixed(3));
  const withinProbeSla = probeLatencyMs < PROBE_SLA_MS;

  return {
    cellsTotal,
    outputCellsTotal,
    hardcodedOutputCellsCount,
    circularReferenceDetected,
    formulaIntegrityScorePct,
    ltvToCacRatio,
    cacPaybackMonths,
    probeLatencyMs,
    withinProbeSla,
  };
}

export function buildExecPmCaseRoomPayload(
  input: CreateExecPmCaseRoomParsed,
  tenantId: string,
  degradedMode: boolean,
  audit: ModelAuditResult,
): ExecPmCaseRoomPayload {
  const modelDigestSha256 = computeSha256Hex({
    tenantId,
    candidateSessionId: input.candidateSessionId,
    caseType: input.caseType,
    cacUsd: input.cacUsd,
    ltvUsd: input.ltvUsd,
    monthlyGrossMarginUsd: input.monthlyGrossMarginUsd,
    cells: input.cells,
  });

  return {
    candidateSessionId: input.candidateSessionId,
    caseType: input.caseType,
    roomMode: degradedMode ? "STATIC_SHEET_AUDIT_FALLBACK" : "LIVE_SPREADSHEET_MODEL_ROOM",
    cells: input.cells,
    cellsTotal: audit.cellsTotal,
    outputCellsTotal: audit.outputCellsTotal,
    hardcodedOutputCellsCount: audit.hardcodedOutputCellsCount,
    circularReferenceDetected: audit.circularReferenceDetected,
    formulaIntegrityScorePct: audit.formulaIntegrityScorePct,
    cacUsd: input.cacUsd,
    ltvUsd: input.ltvUsd,
    monthlyGrossMarginUsd: input.monthlyGrossMarginUsd,
    ltvToCacRatio: audit.ltvToCacRatio,
    cacPaybackMonths: audit.cacPaybackMonths,
    probeLatencyMs: audit.probeLatencyMs,
    withinProbeSla: audit.withinProbeSla,
    modelDigestSha256,
    degradedMode,
    reviewerNotes: null,
  };
}
