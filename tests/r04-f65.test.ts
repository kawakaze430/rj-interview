import assert from "node:assert/strict";
import test from "node:test";
import { actor } from "./review-actors";
import { assign, revise, report, kappa } from "../scoring/shadow-calibration/interviewer_training_shadow_calibration_mode_adapter";
import { create } from "../scoring/shadow-calibration/interviewer_training_shadow_calibration_mode_schema";

const trainee = actor(204);
const gold = [1,2,3,4];
const mocks = ["a","b","c"].map(id => ({ id, recording: "ref" + id, gold }));
const setup = { track: "platform", trainee: trainee.actorId, mocks };
test("F65 rejects duplicate evidence and hides pending grades", () => {
  assert.equal(create.safeParse({ ...setup, mocks: [...mocks,mocks[0]] }).success,false);
  const state = assign(setup,actor(201,"OWNER"));
  assert.doesNotMatch(JSON.stringify(report(state,trainee)),/gold/);
  assert.equal(kappa(gold,gold),1);
  assert.throws(() => kappa([1,1],[1,1]));
});
test("F65 three successive scores and a bounded, revocable grant", () => {
  let v = assign(setup,actor(201,"ADMIN"));
  const score = (id: string, ratings = gold) => revise(v,{ id: "x", expectedVersion: 1, action: "score", mockId: id, ratings },trainee,100);
  v = score("a");
  assert.throws(() => score("a"));
  v = score("b");
  assert.equal(score("c",[4,3,2,1]).streak,0);
  v = score("c");
  assert.equal(report(v,trainee,101).eligible,true);
  assert.equal(report(v,trainee,v.expires!).eligible,false);
});
