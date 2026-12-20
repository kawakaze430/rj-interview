import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const PACK_GOVERNANCE_FEATURE_ID = "R04-F54" as const;
export const PACK_GOVERNANCE_EVENT_TYPE =
  "com.vitatalent.r04.assessment_pack_governance_legal_sign_off.v1" as const;
export const PACK_GOVERNANCE_EVENT_SOURCE =
  "/api/v2/rj_interview/assessment-pack-governance-legal-sign-off" as const;
export const PACK_GOVERNANCE_TABLE_NAME = "rj_interview_pack_governance_f54" as const;

export const REQUIRED_APPROVAL_ROLES = ["HR", "LEGAL", "BAR_RAISER"] as const;

export const ApprovalSignOffSchema = z.object({
  role: z.enum(["HR", "LEGAL", "BAR_RAISER"]),
  approverId: z.string().trim().min(1).max(128),
  approved: z.boolean(),
  signedAtIso: z.string().datetime({ offset: true }),
  rationale: z.string().trim().max(500).optional(),
});

export const CreatePackGovernanceSchema = z.object({
  packKey: z.string().trim().min(1).max(128),
  packVersionTag: z.string().trim().min(1).max(64),
  previousPromptSnapshot: z.string().max(10000).default(""),
  proposedPromptSnapshot: z.string().min(1).max(10000),
  approvals: z.array(ApprovalSignOffSchema).max(10).default([]),
  publishToProd: z.boolean().default(false),
  simulateDegraded: z.boolean().optional(),
});

export const UpdatePackGovernanceSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  approvals: z.array(ApprovalSignOffSchema).max(10).optional(),
  publishToProd: z.boolean().optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeletePackGovernanceSchema = z.object({
  id: z.string().uuid(),
});

export type ApprovalSignOff = z.infer<typeof ApprovalSignOffSchema>;
export type CreatePackGovernanceInput = z.input<typeof CreatePackGovernanceSchema>;
export type CreatePackGovernanceParsed = z.output<typeof CreatePackGovernanceSchema>;

export interface PackGovernancePayload {
  packKey: string;
  packVersionTag: string;
  governanceMode: "R22_APPROVAL_GATE" | "DRAFT_ONLY_FALLBACK";
  approvals: ApprovalSignOff[];
  missingApprovalRoles: Array<"HR" | "LEGAL" | "BAR_RAISER">;
  allGatesApproved: boolean;
  executableInProd: boolean;
  previousPromptHashSha256: string;
  proposedPromptHashSha256: string;
  diffCharDelta: number;
  diffAuditDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type PackGovernanceRow = CoreStateRow<PackGovernancePayload>;
