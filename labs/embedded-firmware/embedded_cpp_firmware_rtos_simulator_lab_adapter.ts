import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  EMBEDDED_FIRMWARE_LAB_TABLE_NAME,
  MAX_COMPILE_AND_RUN_SLA_MS,
  type CreateEmbeddedFirmwareLabParsed,
  type EmbeddedFirmwareLabPayload,
  type PeripheralType,
} from "./embedded_cpp_firmware_rtos_simulator_lab_schema";

export function createEmbeddedFirmwareLabSupabaseRepository(): CoreStateRepository<EmbeddedFirmwareLabPayload> {
  return createSupabaseStateRepository<EmbeddedFirmwareLabPayload>(
    EMBEDDED_FIRMWARE_LAB_TABLE_NAME,
  );
}

export function computeFirmwareScorePct(params: {
  memorySafe: boolean;
  withinCycleBudget: boolean;
  peripheralsTested: PeripheralType[];
}): number {
  const memoryScore = params.memorySafe ? 50 : 0;
  const cycleScore = params.withinCycleBudget ? 30 : 0;
  const peripheralScore = 20 * Math.min(1, params.peripheralsTested.length / 3);
  return Math.round((memoryScore + cycleScore + peripheralScore) * 100) / 100;
}

export function buildEmbeddedFirmwareLabPayload(
  input: CreateEmbeddedFirmwareLabParsed,
  tenantId: string,
  degradedMode: boolean,
): EmbeddedFirmwareLabPayload {
  const memorySafe = input.asanErrorsCount === 0;
  const withinCycleBudget = input.cycleBudgetUsed <= input.cycleBudgetLimit;
  const withinExecSla = input.compileAndRunMs < MAX_COMPILE_AND_RUN_SLA_MS;
  const firmwareScorePct = computeFirmwareScorePct({
    memorySafe,
    withinCycleBudget,
    peripheralsTested: input.peripheralsTested,
  });
  const labMode: EmbeddedFirmwareLabPayload["labMode"] = degradedMode
    ? "STATIC_ASAN_TRACE_FALLBACK"
    : "RTOS_QEMU_SIMULATOR";

  const traceDigestSha256 = computeSha256Hex({
    tenantId,
    candidateSessionId: input.candidateSessionId,
    targetMcu: input.targetMcu,
    peripheralsTested: input.peripheralsTested,
    asanErrorsCount: input.asanErrorsCount,
    cycleBudgetUsed: input.cycleBudgetUsed,
    cycleBudgetLimit: input.cycleBudgetLimit,
    compileAndRunMs: input.compileAndRunMs,
    labMode,
  });

  return {
    candidateSessionId: input.candidateSessionId,
    targetMcu: input.targetMcu,
    peripheralsTested: input.peripheralsTested,
    asanErrorsCount: input.asanErrorsCount,
    cycleBudgetUsed: input.cycleBudgetUsed,
    cycleBudgetLimit: input.cycleBudgetLimit,
    compileAndRunMs: input.compileAndRunMs,
    memorySafe,
    withinCycleBudget,
    withinExecSla,
    firmwareScorePct,
    labMode,
    traceDigestSha256,
    degradedMode,
    reviewerNotes: null,
  };
}
