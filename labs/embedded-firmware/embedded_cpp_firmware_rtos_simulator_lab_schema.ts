import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const EMBEDDED_FIRMWARE_LAB_FEATURE_ID = "R04-F63" as const;
export const EMBEDDED_FIRMWARE_LAB_EVENT_TYPE =
  "com.vitatalent.r04.embedded_cpp_firmware_rtos_simulator_lab.v1" as const;
export const EMBEDDED_FIRMWARE_LAB_EVENT_SOURCE =
  "/api/v2/rj_interview/embedded-cpp-firmware-rtos-simulator-lab" as const;
export const EMBEDDED_FIRMWARE_LAB_TABLE_NAME =
  "rj_interview_embedded_firmware_labs_f63" as const;
export const MAX_COMPILE_AND_RUN_SLA_MS = 8000;
export const DEFAULT_COMPILE_AND_RUN_MS = 4200;

export const TargetMcuSchema = z.enum(["ARM_CORTEX_M4", "ARM_CORTEX_M7", "RISC_V_RV32"]);
export type TargetMcu = z.infer<typeof TargetMcuSchema>;

export const PeripheralSchema = z.enum(["ISR", "SPI", "I2C", "DMA", "UART"]);
export type PeripheralType = z.infer<typeof PeripheralSchema>;

export const CreateEmbeddedFirmwareLabSchema = z.object({
  candidateSessionId: z.string().trim().min(1).max(128),
  targetMcu: TargetMcuSchema.default("ARM_CORTEX_M4"),
  peripheralsTested: z.array(PeripheralSchema).min(1).max(5),
  asanErrorsCount: z.number().int().min(0),
  cycleBudgetUsed: z.number().int().min(0),
  cycleBudgetLimit: z.number().int().positive(),
  compileAndRunMs: z.number().min(0).default(DEFAULT_COMPILE_AND_RUN_MS),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateEmbeddedFirmwareLabSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  asanErrorsCount: z.number().int().min(0).optional(),
  cycleBudgetUsed: z.number().int().min(0).optional(),
  cycleBudgetLimit: z.number().int().positive().optional(),
  compileAndRunMs: z.number().min(0).optional(),
  peripheralsTested: z.array(PeripheralSchema).min(1).max(5).optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteEmbeddedFirmwareLabSchema = z.object({
  id: z.string().uuid(),
});

export type CreateEmbeddedFirmwareLabInput = z.input<typeof CreateEmbeddedFirmwareLabSchema>;
export type CreateEmbeddedFirmwareLabParsed = z.output<typeof CreateEmbeddedFirmwareLabSchema>;

export interface EmbeddedFirmwareLabPayload {
  candidateSessionId: string;
  targetMcu: TargetMcu;
  peripheralsTested: PeripheralType[];
  asanErrorsCount: number;
  cycleBudgetUsed: number;
  cycleBudgetLimit: number;
  compileAndRunMs: number;
  memorySafe: boolean;
  withinCycleBudget: boolean;
  withinExecSla: boolean;
  firmwareScorePct: number;
  labMode: "RTOS_QEMU_SIMULATOR" | "STATIC_ASAN_TRACE_FALLBACK";
  traceDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type EmbeddedFirmwareLabRow = CoreStateRow<EmbeddedFirmwareLabPayload>;
