import { getValidatedSigningSecret } from "@/lib/server-auth-guard";
import { computeHmacSha256Hex, timingSafeEqualHex } from "../../core/shared/production_kernel";
import { check, requireAccess, requireAdmin, type Actor } from "../../core/review/access";
import type { Setup, Edit, Claim, Mobility } from "./internal_mobility_workforce_skills_verification_schema";

export function signature(claim: Claim, key = getValidatedSigningSecret()) {
  return computeHmacSha256Hex({ purpose: "r19.internal-skill.v1", claim }, key);
}
export function attest(input: Setup, actor: Actor): Mobility {
  requireAdmin(actor);
  requireAccess(![input.employeeId,input.manager].includes(actor.actorId));
  return { ...input, issuer: actor.actorId, badge: null, shared: false, revoked: false };
}
export function change(v: Mobility, edit: Edit, a: Actor): Mobility {
  const issuer = a.actorId === v.issuer;
  if (issuer) requireAdmin(a);
  requireAccess(a.actorId === v.employeeId || (issuer && edit.action === "revoke"));
  check(!v.revoked, "This assessment has been revoked.");
  if (edit.action === "revoke") return { ...v, shared: false, revoked: true, badge: null, skillAssessments: [], openInternalRoles: [] };
  if (edit.action === "accept") {
    const skills = v.skillAssessments.filter(s => s.verifiedScore >= s.targetThreshold).map(s => s.skillName);
    check(skills.length && !v.badge, "No new badge is available.");
    const claim = { employee: v.employeeId, assessment: v.assessment, tenant: a.tenantId,
      issuer: v.issuer, skills, issuedAt: new Date().toISOString() };
    return { ...v, badge: { claim, signature: signature(claim) } };
  }
  check(v.badge, "Badge acceptance is required.");
  return { ...v, shared: edit.action === "share" };
}

export function project(v: Mobility, a: Actor) {
  const employee = a.actorId === v.employeeId;
  if (!employee) requireAdmin(a);
  if (a.actorId === v.issuer) return { assessment: v.assessment, revoked: v.revoked };
  requireAccess(employee || (v.manager === a.actorId && v.shared && !!v.badge && !v.revoked));
  if (v.badge) {
    const { claim, signature: mac } = v.badge;
    const previous = process.env.RJ_INTERVIEW_PREVIOUS_SIGNING_SECRET?.trim();
    requireAccess(claim.tenant === a.tenantId && claim.employee === v.employeeId && claim.assessment === v.assessment &&
      (timingSafeEqualHex(mac,signature(claim)) || !!(previous && previous.length >= 32 && timingSafeEqualHex(mac,signature(claim,previous)))));
  }
  if (!employee) return { badge: v.badge };
  const skills = new Set(v.badge?.claim.skills.map(s => s.toLowerCase()));
  const matches = v.openInternalRoles.filter(role => role.requiredSkills.every(s => skills.has(s.toLowerCase())));
  return { manager: v.manager, managerOptInSharing: v.shared, badge: v.badge, revoked: v.revoked,
    assessments: v.skillAssessments, matches };
}

export function verifyBadge(v: Mobility, a: Actor, candidate: string) {
  const view = project(v,a);
  requireAccess(!v.revoked && !!view.badge && timingSafeEqualHex(candidate,view.badge.signature));
  return view.badge.claim;
}
