import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { actor } from "./review-actors";
import { sign, verify, type RecordRow } from "../core/review/access";
import { openLoop, submit, applyBlindReadGate } from "../scoring/blind-score-lock/blind_pre_debrief_score_lock_adapter";
import { create, patch } from "../scoring/blind-score-lock/blind_pre_debrief_score_lock_schema";
import { workflow } from "../scoring/blind-score-lock/blind_pre_debrief_score_lock_service";
import { authenticateServerRequest } from "../src/lib/server-auth-guard";

const owner = actor(201,"OWNER"), first = actor(204), second = actor(205);
const input = { candidateSessionId: "s", loopId: "loop", aiCompositeScore: 90,
  interviewers: [first.actorId, second.actorId] };
const score = { id: randomUUID(), expectedVersion: 1, rating: 3, evidenceQuotes: ["hidden"] };
test("R04-F71 accepts only original submissions by real panelists", () => {
  assert.throws(() => openLoop(input, first));
  assert.equal(create.safeParse({ ...input, interviewers: [first.actorId, first.actorId] }).success, false);
  assert.equal(patch.safeParse({ ...score, viewer: first.actorId }).success, false);
  assert.equal(patch.safeParse({ ...score, evidenceQuotes: [] }).success, false);
  const loop = submit(openLoop(input, owner), score, first);
  assert.throws(() => submit(loop, score, first));
  assert.throws(() => submit(loop, score, owner));
  assert.throws(() => applyBlindReadGate(loop, actor(208).actorId, owner.actorId));
  for (const reader of [owner, second]) {
    const view = applyBlindReadGate(loop, reader.actorId, owner.actorId);
    assert.equal(view.peerScoresHiddenForViewer, true);
    assert.doesNotMatch(JSON.stringify(view), /hidden|aiCompositeScore/);
  }
  assert.equal(applyBlindReadGate(submit(loop, score, second), second.actorId, owner.actorId).aiCompositeScore, 90);
});
test("review signatures bind workspace, table, actor, revision and content through key rotation", () => {
  const previous = randomUUID();
  const row: RecordRow<ReturnType<typeof openLoop>> = {
    id: score.id, actor_id: owner.actorId, tenant_id: owner.tenantId, status: "PENDING", version: 1,
    updated_at: "", created_at: "", idempotency_key: "", audit_checksum: "",
    payload_json: { format: "review.v1", by: owner.actorId, role: "OWNER", label: "l", key: null,
      readers: [owner.actorId], value: openLoop(input, owner) },
  };
  row.audit_checksum = sign(workflow.table, row, previous);
  const env = { ...process.env };
  try {
    delete process.env.RJ_INTERVIEW_SIGNING_SECRET;
    assert.throws(() => verify(workflow.table, row, owner));
    process.env.RJ_INTERVIEW_SIGNING_SECRET = randomUUID();
    process.env.RJ_INTERVIEW_PREVIOUS_SIGNING_SECRET = previous;
    assert.deepEqual(verify(workflow.table, row, owner), row.payload_json.value);
    assert.throws(() => verify(workflow.table, { ...row, version: 2 }, owner));
    assert.throws(() => verify(workflow.table, row, first));
    delete process.env.RJ_INTERVIEW_PREVIOUS_SIGNING_SECRET;
    assert.throws(() => verify(workflow.table, row, owner));
  } finally { process.env = env; }
});
test("workspace selection cannot grant an unrelated membership", async () => {
  const result = await authenticateServerRequest(new Request("https://example.test"), {
    workspaceId: randomUUID(), explicitWorkspace: true, lookup: {
      async findPrimaryMembership() { return { workspaceId: owner.tenantId, role: "OWNER" }; },
      async getSessionUser() { return { id: owner.actorId }; }, async findApiKey() { return null; },
      async touchApiKeyLastUsed() {}, checkApiKeyRateLimit: () => null,
    },
  });
  assert.equal(result.ok, false);
});

test("F71 each reviewer unlocks individually, the meeting unlocks only after the entire panel", () => {
  const third = actor(207);
  let state = openLoop({...input, interviewers:[...input.interviewers,third.actorId]},owner);
  state = submit(state,score,first);
  state = submit(state,{...score,rating:5},second);
  assert.equal(applyBlindReadGate(state,first.actorId,owner.actorId).submissions?.[second.actorId].rating,5);
  for (const p of [owner,third]) {
    const v = applyBlindReadGate(state,p.actorId,owner.actorId);
    assert.equal(v.debriefUnlocked,false);
    assert.doesNotMatch(JSON.stringify(v),/hidden|submissions|aiCompositeScore/);
  }
  state = submit(state,score,third);
  assert.equal(applyBlindReadGate(state,owner.actorId,owner.actorId).debriefUnlocked,true);
});
