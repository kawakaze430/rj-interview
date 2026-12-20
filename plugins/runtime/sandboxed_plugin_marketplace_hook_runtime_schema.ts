import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const PLUGIN_FEATURE_ID = "R04-F32" as const;
export const PLUGIN_EVENT_TYPE =
  "com.vitatalent.r04.sandboxed_plugin_marketplace_hook_runtime.v1" as const;
export const PLUGIN_EVENT_SOURCE =
  "/api/v2/rj_interview/sandboxed-plugin-marketplace-hook-runtime" as const;
export const PLUGIN_TABLE_NAME = "rj_interview_installed_extensions_f32" as const;
export const HOOK_COLD_START_SLA_MS = 20;

export const PluginHookTriggerSchema = z.enum([
  "ON_SESSION_START",
  "ON_RUBRIC_SCORED",
  "ON_TRANSCRIPT_COMMIT",
  "ON_SCORECARD_EXPORT",
]);

export const PluginCapabilitySchema = z.enum([
  "read:rubric",
  "read:transcript",
  "emit:webhook",
  "write:annotation",
  "network:egress",
  "fs:write",
]);

export const ALLOWED_SANDBOX_CAPABILITIES = new Set<string>([
  "read:rubric",
  "read:transcript",
  "emit:webhook",
  "write:annotation",
]);

export const CreatePluginInstallSchema = z.object({
  pluginSlug: z
    .string()
    .trim()
    .min(2)
    .max(80)
    .regex(/^[a-z0-9-]+$/),
  pluginVersion: z.string().trim().min(3).max(32),
  hookTrigger: PluginHookTriggerSchema,
  requestedCapabilities: z.array(PluginCapabilitySchema).min(1).max(10),
  manifestSignatureHex: z
    .string()
    .regex(/^[a-f0-9]{64}$/i)
    .optional(),
  memoryLimitMb: z.number().int().min(16).max(256).default(64),
  timeoutMs: z.number().int().min(50).max(5000).default(500),
  simulateDegraded: z.boolean().optional(),
});

export const UpdatePluginInstallSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  enabled: z.boolean().optional(),
  requestedCapabilities: z.array(PluginCapabilitySchema).min(1).max(10).optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeletePluginInstallSchema = z.object({
  id: z.string().uuid(),
});

export type PluginHookTrigger = z.infer<typeof PluginHookTriggerSchema>;
export type PluginCapability = z.infer<typeof PluginCapabilitySchema>;
export type CreatePluginInstallInput = z.input<typeof CreatePluginInstallSchema>;
export type CreatePluginInstallParsed = z.output<typeof CreatePluginInstallSchema>;

export interface PluginRuntimePayload {
  pluginSlug: string;
  pluginVersion: string;
  hookTrigger: PluginHookTrigger;
  enabled: boolean;
  sandboxMode: "ISOLATED_V8_CAPABILITY" | "DISABLED_SAFE_FALLBACK";
  grantedCapabilities: PluginCapability[];
  deniedCapabilities: PluginCapability[];
  manifestDigestSha256: string;
  signatureVerified: boolean;
  memoryLimitMb: number;
  timeoutMs: number;
  coldStartLatencyMs: number;
  withinColdStartSla: boolean;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type PluginRuntimeRow = CoreStateRow<PluginRuntimePayload>;
