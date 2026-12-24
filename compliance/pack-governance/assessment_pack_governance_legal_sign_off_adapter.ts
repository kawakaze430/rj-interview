import {
  computeSha256Hex,
  DomainError,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  PACK_GOVERNANCE_TABLE_NAME,
  REQUIRED_APPROVAL_ROLES,
  type ApprovalSignOff,
  type CreatePackGovernanceParsed,
  type PackGovernancePayload,
} from "./assessment_pack_governance_legal_sign_off_schema";

export function createPackGovernanceSupabaseRepository(): CoreStateRepository<PackGovernancePayload> {
  return createSupabaseStateRepository<PackGovernancePayload>(PACK_GOVERNANCE_TABLE_NAME);
}

export function evaluateApprovalGates(approvals: ApprovalSignOff[]): {
  missingApprovalRoles: Array<"HR" | "LEGAL" | "BAR_RAISER">;
  allGatesApproved: boolean;
} {
  const approvedRoles = new Set(
    approvals.filter((a) => a.approved).map((a) => a.role),
  );
  const missingApprovalRoles = REQUIRED_APPROVAL_ROLES.filter(
    (role) => !approvedRoles.has(role),
  );
  return {
    missingApprovalRoles,
    allGatesApproved: missingApprovalRoles.length === 0,
  };
}

export function buildPackGovernancePayload(
  input: CreatePackGovernanceParsed,
  tenantId: string,
  degradedMode: boolean,
): PackGovernancePayload {
  const gate = evaluateApprovalGates(input.approvals);
  if (input.publishToProd && !gate.allGatesApproved) {
    throw new DomainError(
      "UNAPPROVED_PACK_EXECUTION_BLOCKED",
      `Cannot publish pack '${input.packKey}' to prod; missing required approvals: ${gate.missingApprovalRoles.join(", ")}.`,
      400,
      { missingApprovalRoles: gate.missingApprovalRoles },
    );
  }

  const previousPromptHashSha256 = computeSha256Hex(input.previousPromptSnapshot);
  const proposedPromptHashSha256 = computeSha256Hex(input.proposedPromptSnapshot);
  const diffCharDelta =
    input.proposedPromptSnapshot.length - input.previousPromptSnapshot.length;
  const executableInProd = !degradedMode && input.publishToProd && gate.allGatesApproved;

  const diffAuditDigestSha256 = computeSha256Hex({
    tenantId,
    packKey: input.packKey,
    packVersionTag: input.packVersionTag,
    previousPromptHashSha256,
    proposedPromptHashSha256,
    approvals: input.approvals,
    executableInProd,
  });

  return {
    packKey: input.packKey,
    packVersionTag: input.packVersionTag,
    governanceMode: degradedMode ? "DRAFT_ONLY_FALLBACK" : "R22_APPROVAL_GATE",
    approvals: input.approvals,
    missingApprovalRoles: gate.missingApprovalRoles,
    allGatesApproved: gate.allGatesApproved,
    executableInProd,
    previousPromptHashSha256,
    proposedPromptHashSha256,
    diffCharDelta,
    diffAuditDigestSha256,
    degradedMode,
    reviewerNotes: null,
  };
}
