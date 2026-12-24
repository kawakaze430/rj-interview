import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import type {
  CiQualitySnapshotPayload,
  CreateCiSnapshotInput,
  UpdateCiSnapshotInput,
} from "./automated_contract_load_regression_ci_suite_schema";

export function createCiSnapshotSupabaseRepository(): CoreStateRepository<CiQualitySnapshotPayload> {
  return createSupabaseStateRepository<CiQualitySnapshotPayload>(
    "rj_interview_ci_quality_snapshots_f15",
  );
}

export function evaluateCiQualitySnapshot(
  input: CreateCiSnapshotInput,
  degradedMode: boolean,
  fallbackReason?: string,
): CiQualitySnapshotPayload {
  const passedChecks = input.checks.filter((c) => c.passed).length;
  const failedChecks = input.checks.length - passedChecks;
  const totalDurationMs = Number(
    input.checks.reduce((s, c) => s + c.durationMs, 0).toFixed(2),
  );
  const withinSlaBudget = totalDurationMs <= input.maxRuntimeMinutes * 60_000;

  const contractDigest = computeSha256Hex(
    input.checks
      .map((c) => ({
        suiteName: c.suiteName,
        category: c.category,
        schemaHash: c.schemaHash ?? "none",
      }))
      .sort((a, b) => a.suiteName.localeCompare(b.suiteName)),
  );

  const schemaDriftDetected = Boolean(
    input.expectedContractHash && input.expectedContractHash !== contractDigest,
  );

  const overallVerdict: CiQualitySnapshotPayload["overallVerdict"] = degradedMode
    ? "DEGRADED"
    : failedChecks === 0 && !schemaDriftDetected && withinSlaBudget
      ? "PASS"
      : "FAIL";

  return {
    commitSha: input.commitSha,
    branchName: input.branchName,
    overallVerdict,
    totalChecks: input.checks.length,
    passedChecks,
    failedChecks,
    totalDurationMs,
    schemaDriftDetected,
    withinSlaBudget,
    contractDigest,
    degradedMode,
    ...(fallbackReason ? { fallbackReason } : {}),
  };
}

export function updateCiQualitySnapshot(
  existing: CiQualitySnapshotPayload,
  input: UpdateCiSnapshotInput,
  degradedMode: boolean,
  fallbackReason?: string,
): CiQualitySnapshotPayload {
  return {
    ...existing,
    ...(input.reviewerSignOff !== undefined
      ? { reviewerSignOff: input.reviewerSignOff }
      : {}),
    ...(input.reviewerNotes !== undefined
      ? { reviewerNotes: input.reviewerNotes }
      : {}),
    degradedMode,
    ...(fallbackReason ? { fallbackReason } : {}),
  };
}
