import { check, requireAccess, requireAdmin, type Actor } from "../../core/review/access";
import { computeSha256Hex } from "../../core/shared/production_kernel";
import { roles, type Change, type Pack, type Setup } from "./assessment_pack_governance_legal_sign_off_schema";

export function draft(input: Setup, a: Actor): Pack {
  requireAccess(a.role === "OWNER" && !roles.some(r => input[r] === a.actorId));
  const digest = computeSha256Hex([a.tenantId, input.packKey, 1, input.prompt]);
  return { ...input, author: a.actorId, published: false, digest, approvals: {},
    history: [{ action: "create", by: a.actorId, at: new Date().toISOString(), prompt: input.prompt, digest }] };
}
export function transition(pack: Pack, edit: Change, a: Actor, snapshot?: string): Pack {
  requireAdmin(a);
  const role = roles.find(r => pack[r] === a.actorId);
  const author = a.actorId === pack.author && a.role === "OWNER";
  requireAccess(author || !!role);
  const next = { ...pack, approvals: { ...pack.approvals } };
  switch (edit.action) {
    case "bind":
      requireAccess(author && (!pack.interviewId || pack.interviewId === edit.interviewId));
      check(snapshot && snapshot.length <= 200000, "Interview missing or oversized.");
      check(!pack.interviewId || snapshot !== pack.prompt || !pack.published, "This revision is live.");
      next.interviewId = edit.interviewId;
      next.prompt = snapshot;
      next.digest = computeSha256Hex([a.tenantId,pack.packKey,edit.interviewId,edit.expectedVersion+1,snapshot]);
      next.approvals = {};
      next.published = false;
      break;
    case "revise":
      check(!pack.interviewId, "Capture the interview again to change a bound pack.");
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
    ...(edit.action === "revise" || edit.action === "bind" ? { prompt: next.prompt } : {}), ...(edit.action === "execute" ? { run: edit.run } : {}) }];
  return next;
}


export function differences(pack: Pack) {
  const snapshots = pack.history.filter(entry => entry.prompt !== undefined);
  return snapshots.slice(1).map((entry,i) => {
    const before = snapshots[i].prompt!.split("\n"), after = entry.prompt!.split("\n");
    const edits = Array.from({ length: Math.max(before.length, after.length) },(_,j) => j)
      .filter(j => before[j] !== after[j])
      .map(j => ({ line: j+1, before: before[j] ?? null, after: after[j] ?? null }));
    return { from: snapshots[i].digest, to: entry.digest, by: entry.by, at: entry.at, edits };
  });
}
