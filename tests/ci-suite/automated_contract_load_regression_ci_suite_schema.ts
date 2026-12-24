import { z } from "zod";

export const SuiteCheckSchema = z.object({
  suiteName: z.string().trim().min(1).max(120),
  category: z.enum(["contract", "load", "idor_fuzz", "schema_drift", "regression"]),
  passed: z.boolean(),
  durationMs: z.number().min(0),
  p95LatencyMs: z.number().min(0).optional(),
  schemaHash: z.string().trim().min(8).max(128).optional(),
});

export const CreateCiSnapshotSchema = z.object({
  commitSha: z.string().trim().min(7).max(64),
  branchName: z.string().trim().min(1).max(120),
  expectedContractHash: z.string().trim().min(8).max(128).optional(),
  checks: z.array(SuiteCheckSchema).min(1).max(100),
  maxRuntimeMinutes: z.number().min(1).max(60).default(8),
  simulateDegraded: z.boolean().optional().default(false),
});

export const UpdateCiSnapshotSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().min(1),
  reviewerSignOff: z.enum(["APPROVED", "WAIVED", "BLOCKED"]).optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional().default(false),
});

export const DeleteCiSnapshotSchema = z.object({
  id: z.string().uuid(),
});

export type CreateCiSnapshotInput = z.infer<typeof CreateCiSnapshotSchema>;
export type UpdateCiSnapshotInput = z.infer<typeof UpdateCiSnapshotSchema>;

export interface CiQualitySnapshotPayload {
  commitSha: string;
  branchName: string;
  overallVerdict: "PASS" | "FAIL" | "DEGRADED";
  totalChecks: number;
  passedChecks: number;
  failedChecks: number;
  totalDurationMs: number;
  schemaDriftDetected: boolean;
  withinSlaBudget: boolean;
  contractDigest: string;
  reviewerSignOff?: "APPROVED" | "WAIVED" | "BLOCKED";
  reviewerNotes?: string;
  degradedMode: boolean;
  fallbackReason?: string;
}
