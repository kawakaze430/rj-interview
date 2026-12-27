import { check, requireAccess, requireAdmin, type Actor } from "../../core/review/access";
import { computeSha256Hex } from "../../core/shared/production_kernel";
import { roles, type Change, type Pack, type Setup } from "./assessment_pack_governance_legal_sign_off_schema";

export function draft(input: Setup, a: Actor): Pack {
  requireAccess(a.role === "OWNER" && !roles.some(r => input[r] === a.actorId));
  const digest = computeSha256Hex([a.tenantId, input.packKey, 1, input.prompt]);
  return { ...input, author: a.actorId, published: false, digest, approvals: {},
    history: [{ action: "create", by: a.actorId, at: new Date().toISOString(), prompt: input.prompt, digest }] };
}
export function transition(pack: Pack, edit: Change, a: Actor): Pack {
  requireAdmin(a);
  const role = roles.find(r => pack[r] === a.actorId);
  const author = a.actorId === pack.author && a.role === "OWNER";
  requireAccess(author || !!role);
  const next = { ...pack, approvals: { ...pack.approvals } };
  switch (edit.action) {
    case "revise":
      requireAccess(author);
      check(edit.prompt !== pack.prompt, "The prompt is unchanged.");
      next.prompt = edit.prompt;
      next.digest = computeSha256Hex([a.tenantId, pack.packKey, edit.expectedVersion + 1, edit.prompt]);
      next.approvals = {};
      next.published = false;
      break;
    case "approve":
      requireAccess(!!role && !author);
      check(edit.digest === pack.digest && !pack.approvals[role], "Review the current, unsigned revision.");
      next.approvals[role] = edit.digest;
      break;
    case "revoke":
      if (role) delete next.approvals[role];
      else next.approvals = {};
      next.published = false;
      break;
    case "publish":
    case "execute":
      requireAccess(author);
      check(roles.every(r => pack.approvals[r] === pack.digest), "All three approvals are required.");
      if (edit.action === "execute") {
        check(pack.published && edit.digest === pack.digest, "The selected revision is unavailable.");
        check(!pack.history.some(e => e.run === edit.run), "Run already issued.");
      } else {
        check(!pack.published, "Already published.");
        next.published = true;
      }
  }
  next.history = [...pack.history, { by: a.actorId, at: new Date().toISOString(), action: edit.action, digest: next.digest,
    ...(edit.action === "revise" ? { prompt: edit.prompt } : {}), ...(edit.action === "execute" ? { run: edit.run } : {}) }];
  return next;
}
