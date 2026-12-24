import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../../../core/shared/supabase_state_repository";
import {
  CANONICAL_ONBOARDING_STEPS,
  CLS_SLA_MAX,
  INP_SLA_MS,
  LCP_SLA_MS,
  STANDALONE_WEB_APP_TABLE_NAME,
  type CoreWebVitals,
  type CreateStandaloneWebAppSessionParsed,
  type ShellMode,
  type StandaloneWebAppPayload,
} from "./standalone_web_application_schema";

export function createStandaloneWebAppSupabaseRepository(): CoreStateRepository<StandaloneWebAppPayload> {
  return createSupabaseStateRepository<StandaloneWebAppPayload>(
    STANDALONE_WEB_APP_TABLE_NAME,
  );
}

export function computeWithinWebVitalsSla(
  coreWebVitals: CoreWebVitals,
  wcagCriticalViolations: number,
): boolean {
  return (
    coreWebVitals.lcpMs < LCP_SLA_MS &&
    coreWebVitals.cls < CLS_SLA_MAX &&
    coreWebVitals.inpMs < INP_SLA_MS &&
    wcagCriticalViolations === 0
  );
}

export function computeOnboardingProgressPct(completedSteps: readonly string[]): number {
  const canonicalSet = new Set<string>(CANONICAL_ONBOARDING_STEPS);
  const completedCanonical = new Set<string>();
  for (const step of completedSteps) {
    if (canonicalSet.has(step)) {
      completedCanonical.add(step);
    }
  }
  return Math.round((completedCanonical.size / CANONICAL_ONBOARDING_STEPS.length) * 100);
}

export function resolveShellMode(degradedMode: boolean): ShellMode {
  return degradedMode ? "DEGRADED_READ_ONLY_BANNER" : "INTERACTIVE_STANDALONE";
}

export function buildStandaloneWebAppPayload(
  input: CreateStandaloneWebAppSessionParsed,
  tenantId: string,
  degradedMode: boolean,
): StandaloneWebAppPayload {
  const normalizedSteps = [...new Set(input.onboardingCompletedSteps)].sort((a, b) =>
    a.localeCompare(b),
  );
  const sortedFlagEntries = Object.entries(input.featureFlags).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  const normalizedFlags: Record<string, boolean> = Object.fromEntries(sortedFlagEntries);
  const onboardingProgressPct = computeOnboardingProgressPct(normalizedSteps);
  const withinWebVitalsSla = computeWithinWebVitalsSla(
    input.coreWebVitals,
    input.wcagCriticalViolations,
  );
  const shellMode = resolveShellMode(degradedMode);

  const sessionDigestSha256 = computeSha256Hex({
    tenantId,
    activeRoute: input.activeRoute,
    theme: input.theme,
    commandPaletteEnabled: input.commandPaletteEnabled,
    onboardingCompletedSteps: normalizedSteps,
    featureFlags: normalizedFlags,
    coreWebVitals: input.coreWebVitals,
    wcagCriticalViolations: input.wcagCriticalViolations,
    shellMode,
  });

  return {
    activeRoute: input.activeRoute,
    theme: input.theme,
    commandPaletteEnabled: input.commandPaletteEnabled,
    onboardingCompletedSteps: normalizedSteps,
    onboardingProgressPct,
    featureFlags: normalizedFlags,
    coreWebVitals: input.coreWebVitals,
    wcagCriticalViolations: input.wcagCriticalViolations,
    withinWebVitalsSla,
    standaloneGuaranteed: true,
    shellMode,
    degradedMode,
    sessionDigestSha256,
  };
}
