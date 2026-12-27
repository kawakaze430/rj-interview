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

test("F65 exactly 0.80 counts, assigned media is private and stale recording references fail", async () => {
  const { mediaKey } = await import("../scoring/shadow-calibration/panel-delivery");
  const benchmark = [1,1,1,1,1,2,2,2,2,2];
  const trial = [2,...benchmark.slice(1)];
  assert.equal(kappa(benchmark,trial),0.8);
  const coach = actor(201,"ADMIN");
  let v = assign({ ...setup,mocks:mocks.map(m => ({...m,gold:benchmark})) },coach);
  assert.throws(() => mediaKey(v,coach,"a"));
  assert.throws(() => mediaKey(v,trainee,"b"));
  assert.equal(mediaKey(v,trainee,"a"),trainee.tenantId + "/refa.mp4");
  for (const [i,m] of mocks.entries()) {
    v = revise(v,{ id:"test",action:"score",mockId:m.id,ratings:trial,expectedVersion:i+1 },trainee,100);
    assert.equal(report(v,trainee,101).eligible,i===2);
    assert.throws(() => mediaKey(v,trainee,m.id));
  }
  assert.equal(create.safeParse({ ...setup,mocks:[{...mocks[0],recording:"../private"},...mocks.slice(1)] }).success,false);
});

test("F65 sends only a signed role decision, verifies receipts and denies expired or revoked grants", async () => {
  const { deliver } = await import("../scoring/shadow-calibration/panel-delivery");
  const { createHmac, randomUUID } = await import("node:crypto");
  const secret = randomUUID(), endpoint = "https://scheduler.example.test/roles";
  const e = {workspace:trainee.tenantId,trainee:trainee.actorId,sequence:5,revision:4,track:"DB",
    valid_until:new Date(10000).toISOString()};
  const calls: boolean[] = [];
  const send: typeof fetch = async (_,init) => {
    const h = new Headers(init?.headers), raw = String(init?.body);
    assert.equal(h.get("X-R04-Signature"),createHmac("sha256",secret).update(h.get("X-R04-Timestamp")+"."+raw).digest("hex"));
    const msg = JSON.parse(raw);
    assert.equal(h.get("Idempotency-Key"),msg.id);
    assert.doesNotMatch(raw,/recording|ratings|kappa|gold/);
    calls.push(msg.eligible);
    return Response.json({id:msg.id});
  };
  await deliver(e,true,endpoint,secret,send,5);
  await deliver(e,false,endpoint,secret,send,5);
  await deliver(e,true,endpoint,secret,send,10000);
  assert.deepEqual(calls,[true,false,false]);
  await assert.rejects(deliver(e,true,endpoint,secret,async () => Response.json({id:"wrong"})));
  await assert.rejects(deliver(e,true,endpoint,"",send));
});
