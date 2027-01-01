import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { actor } from "./review-actors";
import { draft, transition } from "../compliance/pack-governance/assessment_pack_governance_legal_sign_off_adapter";
import { create } from "../compliance/pack-governance/assessment_pack_governance_legal_sign_off_schema";

const author = actor(201,"OWNER");
const signers = [206,207,208].map(n => actor(n,"ADMIN"));
const setup = { packKey: "a", prompt: "grade", HR: signers[0].actorId, LEGAL: signers[1].actorId, BAR_RAISER: signers[2].actorId };
test("F54 independent signatures bind the current revision and all scheduled runs", () => {
  const base = { id: randomUUID(), expectedVersion: 1 };
  assert.equal(create.safeParse({ ...setup, HR: setup.LEGAL }).success, false);
  assert.throws(() => draft({ ...setup, HR: author.actorId },author));
  let pack = draft(setup,author);
  const approve = { ...base, action: "approve" as const, digest: pack.digest };
  assert.throws(() => transition(pack, approve, author));
  for (const a of signers) pack = transition(pack,approve,a);
  const run = { ...base, action: "execute" as const, digest: pack.digest, run: randomUUID() };
  assert.throws(() => transition(pack, run, author));
  pack = transition(pack,{ ...base, action: "publish" },author);
  pack = transition(pack,run,author);
  assert.throws(() => transition(pack, run, author));
  pack = transition(pack, { ...base, action: "revise", prompt: "new" },author);
  assert.deepEqual(pack.approvals,{});
  assert.throws(() => transition(pack, { ...run, run: randomUUID() }, author));
  assert.throws(() => transition(pack, approve, signers[0]));
});

test("F54 live snapshots pin the target and record line changes, including removals", async () => {
  const { differences } = await import("../compliance/pack-governance/assessment_pack_governance_legal_sign_off_adapter");
  const id = randomUUID(), interviewId = randomUUID();
  const bind = { id, interviewId, action: "bind" as const, expectedVersion: 1 };
  const start = draft(setup,author);
  assert.throws(() => transition(start,bind,signers[0],"fake"));
  assert.throws(() => transition(start,bind,author));
  const v = transition(start,bind,author,"rubric\nquestion");
  assert.throws(() => transition(v,{ ...bind, interviewId:randomUUID() },author,"fake"));
  const next = transition(v,{ ...bind, expectedVersion:2 },author,"rubric");
  assert.notEqual(next.digest,v.digest);
  assert.deepEqual(differences(next)[1].edits,[{ line:2,before:"question",after:null }]);
  assert.throws(() => transition(next,{ ...bind,action:"revise",prompt:"manual" },author));
});
