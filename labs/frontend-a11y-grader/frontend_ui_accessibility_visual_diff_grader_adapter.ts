import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  ASSERTION_SLA_MS,
  FRONTEND_A11Y_GRADER_TABLE_NAME,
  type AxeViolation,
  type CreateFrontendA11yGraderParsed,
  type FrontendA11yGraderPayload,
  type PlaywrightAssertion,
  type ViewportResult,
} from "./frontend_ui_accessibility_visual_diff_grader_schema";

export function createFrontendA11yGraderSupabaseRepository(): CoreStateRepository<FrontendA11yGraderPayload> {
  return createSupabaseStateRepository<FrontendA11yGraderPayload>(
    FRONTEND_A11Y_GRADER_TABLE_NAME,
  );
}

export interface ComputedFrontendA11yMetrics {
  meanSsimScore: number;
  playwrightPassRatePct: number;
  totalPlaywrightDurationMs: number;
  withinAssertionSla: boolean;
  criticalAxeViolationsCount: number;
  seriousAxeViolationsCount: number;
  wcag22AaCompliant: boolean;
  frontendCompositeScorePct: number;
}

export function computeFrontendA11yMetrics(
  viewportResults: ViewportResult[],
  playwrightAssertions: PlaywrightAssertion[],
  axeViolations: AxeViolation[],
): ComputedFrontendA11yMetrics {
  const meanSsimRaw =
    viewportResults.length === 0
      ? 0
      : viewportResults.reduce((sum, item) => sum + item.ssimScore, 0) / viewportResults.length;
  const meanSsimScore = Number(meanSsimRaw.toFixed(4));

  const passedCount = playwrightAssertions.filter((a) => a.passed).length;
  const passRateRaw =
    playwrightAssertions.length === 0 ? 0 : (passedCount / playwrightAssertions.length) * 100;
  const playwrightPassRatePct = Number(passRateRaw.toFixed(2));

  const totalDurationRaw = playwrightAssertions.reduce((sum, a) => sum + a.durationMs, 0);
  const totalPlaywrightDurationMs = Number(totalDurationRaw.toFixed(2));
  const withinAssertionSla = totalPlaywrightDurationMs < ASSERTION_SLA_MS;

  const criticalAxeViolationsCount = axeViolations.filter((v) => v.impact === "critical").length;
  const seriousAxeViolationsCount = axeViolations.filter((v) => v.impact === "serious").length;
  const wcag22AaCompliant =
    criticalAxeViolationsCount === 0 && seriousAxeViolationsCount === 0;

  const a11yScorePct = wcag22AaCompliant ? 100 : 0;
  const compositeRaw =
    meanSsimScore * 100 * 0.35 + playwrightPassRatePct * 0.4 + a11yScorePct * 0.25;
  const frontendCompositeScorePct = Number(
    Math.min(100, Math.max(0, compositeRaw)).toFixed(2),
  );

  return {
    meanSsimScore,
    playwrightPassRatePct,
    totalPlaywrightDurationMs,
    withinAssertionSla,
    criticalAxeViolationsCount,
    seriousAxeViolationsCount,
    wcag22AaCompliant,
    frontendCompositeScorePct,
  };
}

export function buildFrontendA11yGraderPayload(
  input: CreateFrontendA11yGraderParsed,
  tenantId: string,
  degradedMode: boolean,
): FrontendA11yGraderPayload {
  const metrics = computeFrontendA11yMetrics(
    input.viewportResults,
    input.playwrightAssertions,
    input.axeViolations,
  );
  const snapshotDigestSha256 = computeSha256Hex({
    tenantId,
    candidateSessionId: input.candidateSessionId,
    framework: input.framework,
    viewportResults: input.viewportResults,
    playwrightAssertions: input.playwrightAssertions,
    axeViolations: input.axeViolations,
  });

  return {
    candidateSessionId: input.candidateSessionId,
    framework: input.framework,
    graderMode: degradedMode ? "STATIC_DOM_LINT_FALLBACK" : "PLAYWRIGHT_AXE_PIXEL_DIFF",
    viewportResults: input.viewportResults,
    playwrightAssertions: input.playwrightAssertions,
    axeViolations: input.axeViolations,
    meanSsimScore: metrics.meanSsimScore,
    playwrightPassRatePct: metrics.playwrightPassRatePct,
    totalPlaywrightDurationMs: metrics.totalPlaywrightDurationMs,
    withinAssertionSla: metrics.withinAssertionSla,
    criticalAxeViolationsCount: metrics.criticalAxeViolationsCount,
    seriousAxeViolationsCount: metrics.seriousAxeViolationsCount,
    wcag22AaCompliant: metrics.wcag22AaCompliant,
    frontendCompositeScorePct: metrics.frontendCompositeScorePct,
    snapshotDigestSha256,
    degradedMode,
    reviewerNotes: null,
  };
}
