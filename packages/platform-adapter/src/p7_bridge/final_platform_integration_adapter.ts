import { performance } from "node:perf_hooks";
import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../../../core/shared/supabase_state_repository";
import {
  HOP_OVERHEAD_SLA_MS,
  PLATFORM_INTEGRATION_TABLE_NAME,
  type CreatePlatformIntegrationParsed,
  type ParticipatingRepo,
  type PlatformIntegrationPayload,
} from "./final_platform_integration_schema";

export function createPlatformIntegrationSupabaseRepository(): CoreStateRepository<PlatformIntegrationPayload> {
  return createSupabaseStateRepository<PlatformIntegrationPayload>(
    PLATFORM_INTEGRATION_TABLE_NAME,
  );
}

export function hashZedToken(zedToken?: string): string | null {
  if (!zedToken || zedToken.trim().length === 0) {
    return null;
  }
  return computeSha256Hex({ zedToken: zedToken.trim() });
}

export function normalizeParticipatingRepos(repos: ParticipatingRepo[]): ParticipatingRepo[] {
  return Array.from(new Set(repos)).sort((a, b) => a.localeCompare(b));
}

export function buildPlatformIntegrationPayload(
  input: CreatePlatformIntegrationParsed,
  tenantId: string,
  degradedMode: boolean,
): PlatformIntegrationPayload {
  const startedAt = performance.now();

  const normalizedRepos = normalizeParticipatingRepos(input.participatingRepos);
  const zedTokenHash = hashZedToken(input.zedToken);
  const traceId = computeSha256Hex({
    tenantId,
    platformId: input.platformId,
    participatingRepos: normalizedRepos,
    workflowTrack: input.workflowTrack,
    oidcIssuer: input.oidcIssuer,
    zedTokenHash,
  }).slice(0, 32);

  const rawLatencyMs = performance.now() - startedAt;
  const sdkHopLatencyMs = Math.max(0, Number(rawLatencyMs.toFixed(3)));

  return {
    platformId: input.platformId,
    participatingRepos: normalizedRepos,
    workflowTrack: input.workflowTrack,
    zedTokenHash,
    oidcIssuer: input.oidcIssuer,
    sdkHopLatencyMs,
    withinHopOverheadSla: sdkHopLatencyMs < HOP_OVERHEAD_SLA_MS,
    standaloneFallbackReady: true,
    bindingStatus: degradedMode ? "STANDALONE_FALLBACK" : "BOUND_ACTIVE",
    fallbackReason: degradedMode ? "OWNxx_PROVIDER_UNAVAILABLE" : null,
    traceId,
    degradedMode,
    reviewerNotes: null,
  };
}
