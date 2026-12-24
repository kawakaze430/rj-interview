import {
  computeHmacSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  INTERNAL_MOBILITY_TABLE_NAME,
  REDACTED_BADGE_SENTINEL,
  type CreateInternalMobilityParsed,
  type InternalMobilityPayload,
  type InternalMobilityRow,
  type OpenInternalRole,
  type SkillAssessment,
  type ViewerRole,
} from "./internal_mobility_workforce_skills_verification_schema";

export function createInternalMobilitySupabaseRepository(): CoreStateRepository<InternalMobilityPayload> {
  return createSupabaseStateRepository<InternalMobilityPayload>(INTERNAL_MOBILITY_TABLE_NAME);
}

export function computeSkillBadgeSignature(params: {
  tenantId: string;
  employeeId: string;
  assessmentDomain: InternalMobilityPayload["assessmentDomain"];
  certifiedSkills: string[];
  overallReadinessPct: number;
  badgeIssued: boolean;
}): string {
  const secret = process.env.INTERNAL_BADGE_SIGNING_SECRET ?? params.tenantId;
  const canonicalPayload = JSON.stringify({
    tenantId: params.tenantId,
    employeeId: params.employeeId,
    assessmentDomain: params.assessmentDomain,
    certifiedSkills: params.certifiedSkills,
    overallReadinessPct: params.overallReadinessPct,
    badgeIssued: params.badgeIssued,
  });
  return computeHmacSha256Hex(canonicalPayload, secret);
}

function matchInternalRoles(
  openInternalRoles: OpenInternalRole[],
  certifiedSkills: string[],
): OpenInternalRole[] {
  const certifiedSet = new Set(certifiedSkills.map((skill) => skill.trim().toLowerCase()));
  return openInternalRoles.filter((role) => {
    if (role.requiredSkills.length === 0) {
      return false;
    }
    let matchedCount = 0;
    for (const required of role.requiredSkills) {
      if (certifiedSet.has(required.trim().toLowerCase())) {
        matchedCount += 1;
      }
    }
    return matchedCount / role.requiredSkills.length >= 0.7;
  });
}

function computeOverallReadinessPct(skillAssessments: SkillAssessment[]): number {
  if (skillAssessments.length === 0) {
    return 0;
  }
  const total = skillAssessments.reduce((sum, item) => sum + item.verifiedScore, 0);
  return Number((total / skillAssessments.length).toFixed(2));
}

export function buildInternalMobilityPayload(
  input: CreateInternalMobilityParsed,
  tenantId: string,
  degradedMode: boolean,
): InternalMobilityPayload {
  const certifiedSkills = input.skillAssessments
    .filter((item) => item.verifiedScore >= item.targetThreshold)
    .map((item) => item.skillName);

  const skillGaps = input.skillAssessments
    .filter((item) => item.verifiedScore < item.targetThreshold)
    .map((item) => item.skillName);

  const overallReadinessPct = computeOverallReadinessPct(input.skillAssessments);
  const badgeIssued = certifiedSkills.length > 0 && !degradedMode;
  const matchedInternalRoles = matchInternalRoles(input.openInternalRoles, certifiedSkills);

  const signedSkillBadgeHex = computeSkillBadgeSignature({
    tenantId,
    employeeId: input.employeeId,
    assessmentDomain: input.assessmentDomain,
    certifiedSkills,
    overallReadinessPct,
    badgeIssued,
  });

  return {
    employeeId: input.employeeId,
    department: input.department,
    assessmentDomain: input.assessmentDomain,
    mobilityMode: degradedMode ? "OFFLINE_SKILL_SNAPSHOT_FALLBACK" : "LIVE_SKILLS_VERIFICATION",
    skillAssessments: input.skillAssessments,
    openInternalRoles: input.openInternalRoles,
    certifiedSkills,
    skillGaps,
    overallReadinessPct,
    badgeIssued,
    signedSkillBadgeHex,
    matchedInternalRoles,
    managerOptInSharing: input.managerOptInSharing,
    managerVisibilityRedacted: false,
    degradedMode,
    reviewerNotes: null,
  };
}

export function applyManagerVisibilityRedaction(
  row: InternalMobilityRow,
  viewerRole?: ViewerRole,
): InternalMobilityRow {
  if (viewerRole !== "MANAGER" || row.payload_json.managerOptInSharing) {
    return row;
  }

  return {
    ...row,
    payload_json: {
      ...row.payload_json,
      skillAssessments: row.payload_json.skillAssessments.map((item) => ({
        ...item,
        verifiedScore: 0,
      })),
      skillGaps: [],
      signedSkillBadgeHex: REDACTED_BADGE_SENTINEL,
      managerVisibilityRedacted: true,
    },
  };
}
