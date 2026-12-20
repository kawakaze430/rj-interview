import crypto from "node:crypto";
import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  ALLOWED_SANDBOX_CAPABILITIES,
  HOOK_COLD_START_SLA_MS,
  PLUGIN_TABLE_NAME,
  type CreatePluginInstallParsed,
  type PluginCapability,
  type PluginRuntimePayload,
} from "./sandboxed_plugin_marketplace_hook_runtime_schema";

export function createPluginRuntimeSupabaseRepository(): CoreStateRepository<PluginRuntimePayload> {
  return createSupabaseStateRepository<PluginRuntimePayload>(PLUGIN_TABLE_NAME);
}

export function evaluateCapabilities(requested: PluginCapability[]): {
  granted: PluginCapability[];
  denied: PluginCapability[];
} {
  const unique = Array.from(new Set(requested));
  const granted: PluginCapability[] = [];
  const denied: PluginCapability[] = [];
  for (const cap of unique) {
    if (ALLOWED_SANDBOX_CAPABILITIES.has(cap)) {
      granted.push(cap);
    } else {
      denied.push(cap);
    }
  }
  return { granted, denied };
}

export function signPluginManifest(canonicalManifest: string, secret: string): string {
  return crypto
    .createHmac("sha256", secret)
    .update(canonicalManifest, "utf8")
    .digest("hex");
}

export function verifyManifestSignature(
  canonicalManifest: string,
  providedHex?: string,
): boolean {
  const secret = process.env.PLUGIN_MANIFEST_SIGNING_SECRET?.trim();
  if (!secret || !providedHex) return false;
  const expectedHex = signPluginManifest(canonicalManifest, secret);
  const a = Buffer.from(expectedHex, "hex");
  const b = Buffer.from(providedHex.toLowerCase(), "hex");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function buildPluginRuntimePayload(
  input: CreatePluginInstallParsed,
  tenantId: string,
  degradedMode: boolean,
): PluginRuntimePayload {
  const startNs = process.hrtime.bigint();
  const { granted, denied } = evaluateCapabilities(input.requestedCapabilities);
  const canonicalManifest = `${tenantId}|${input.pluginSlug}|${input.pluginVersion}|${input.hookTrigger}|${[...input.requestedCapabilities].sort().join(",")}`;
  const manifestDigestSha256 = computeSha256Hex(canonicalManifest);
  const signatureVerified = degradedMode
    ? false
    : verifyManifestSignature(canonicalManifest, input.manifestSignatureHex);

  const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
  const coldStartLatencyMs = Math.max(0.01, Number(elapsedMs.toFixed(3)));

  return {
    pluginSlug: input.pluginSlug,
    pluginVersion: input.pluginVersion,
    hookTrigger: input.hookTrigger,
    enabled: !degradedMode,
    sandboxMode: degradedMode ? "DISABLED_SAFE_FALLBACK" : "ISOLATED_V8_CAPABILITY",
    grantedCapabilities: degradedMode ? [] : granted,
    deniedCapabilities: degradedMode ? input.requestedCapabilities : denied,
    manifestDigestSha256,
    signatureVerified,
    memoryLimitMb: input.memoryLimitMb,
    timeoutMs: input.timeoutMs,
    coldStartLatencyMs,
    withinColdStartSla: coldStartLatencyMs < HOOK_COLD_START_SLA_MS,
    degradedMode,
    reviewerNotes: null,
  };
}
