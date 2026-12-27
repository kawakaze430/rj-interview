import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { actor } from "./review-actors";
import { attest, project, change, verifyBadge } from "../enterprise/internal-mobility/internal_mobility_workforce_skills_verification_adapter";
import { patch } from "../enterprise/internal-mobility/internal_mobility_workforce_skills_verification_schema";

test("F76 separate issuer, employee and manager with revocable sharing and no key fallback", () => {
  const employee = actor(204), manager = actor(206,"ADMIN");
  let v = attest({ employeeId: employee.actorId, manager: manager.actorId, assessment: randomUUID(),
    skillAssessments: [{ skillName: "SQL", verifiedScore: 83, targetThreshold: 70 }], openInternalRoles: [] },actor(201,"OWNER"));
  const base = { id: randomUUID(), expectedVersion: 1 };
  const accept = { ...base, action: "accept" as const };
  assert.equal(patch.safeParse({ ...accept, viewerRole: "EMPLOYEE" }).success, false);
  assert.throws(() => change(v,accept,manager));
  const env = { ...process.env };
  try {
    delete process.env.RJ_INTERVIEW_SIGNING_SECRET;
    assert.throws(() => change(v,accept,employee));
    process.env.RJ_INTERVIEW_SIGNING_SECRET = randomUUID();
    v = change(v,accept,employee);
    assert.throws(() => project(v,manager));
    v = change(v,{ ...base, action: "share" },employee);
    assert.deepEqual(Object.keys(project(v,manager)), ["badge"]);
    const sig = v.badge!.signature;
    assert.deepEqual(verifyBadge(v,manager,sig).skills,["SQL"]);
    assert.throws(() => verifyBadge(v,actor(201,"OWNER"),sig));
    assert.throws(() => project(v,actor(206)));
    assert.throws(() => project({ ...v, badge: { ...v.badge!, signature: "00" } }, manager));
    v = change(v,{ ...base, action: "revoke" },employee);
    assert.throws(() => project(v,manager));
    assert.equal(v.badge,null);
    assert.throws(() => verifyBadge(v,employee,sig));
  } finally { process.env = env; }
});
