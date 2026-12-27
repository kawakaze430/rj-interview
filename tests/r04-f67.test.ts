import assert from "node:assert/strict";
import test from "node:test";
import { actor } from "./review-actors";
import { initialize, progress, respond, snapshot, estimateEapTheta3PL, information } from "../interview-engine/irt-adaptive/computerized_adaptive_testing_irt_engine_adapter";

const candidate = actor(204);
const bank = Array.from({ length: 30 }, (_,i) => ({ itemId: "id"+i, difficultyB: (i%5-2)*0.25,
  discriminationA: i < 12 ? 0.5 : 2.1, guessingC: 0, prompt: "prompt "+i, options: ["a","b"], answer: 1 }));
const setup = { bank, participant: candidate.actorId, bankRevision: "v1", candidateSessionId: "s", fixedFormItemCount: 30 };
const answer = (itemId: string, choice: number) => ({ itemId, choice, id: "x", expectedVersion: 1 });
test("F67 calibrated synthetic control, restart, no exposure repeats and precise termination", () => {
  assert.equal(information(bank[2],0),0.0625);
  let v = initialize(setup,actor(201,"OWNER"));
  assert.ok(Math.abs(progress(v).theta) < 1e-10);
  assert.doesNotMatch(JSON.stringify(snapshot(v,candidate)), /answer|guessingC/);
  while (progress(v).next) {
    const next = progress(v).next!;
    const input = answer(next.itemId, v.responses.length%2+1);
    v = respond(structuredClone(v),input,candidate);
    assert.throws(() => respond(v,input,candidate));
  }
  const result = progress(v);
  const fixed = bank.map((item,i) => ({ ...item, correct: i%2 === 0 }));
  assert.equal(result.reason,"PRECISION");
  assert.ok(result.standardErrorTheta < 0.30 && result.count <= 18);
  assert.ok(estimateEapTheta3PL(fixed.slice(0,result.count)).standardErrorTheta > result.standardErrorTheta);
  assert.ok(estimateEapTheta3PL(fixed).standardErrorTheta < 0.30);
});
test("F67 extreme responses stay finite and exhausted banks never repeat", () => {
  for (const correct of [true,false]) {
    const e = estimateEapTheta3PL(bank.map(item => ({ ...item, correct })));
    assert.ok(Number.isFinite(e.theta) && e.standardErrorTheta > 0);
  }
  const v = initialize({ ...setup, bank: bank.slice(0,1) },actor(201,"ADMIN"));
  assert.equal(progress(respond(v,answer("id0",1),candidate)).reason,"EXHAUSTED");
});
