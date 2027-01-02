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

test("F67 unsigned, substituted or inflated controls cannot inflate savings",async t=>{
  const {create}=await import("../interview-engine/irt-adaptive/computerized_adaptive_testing_irt_engine_schema");
  const {computeSha256Hex,computeHmacSha256Hex}=await import("../core/shared/production_kernel");
  const admin=actor(201,"OWNER"),key=(await import("node:crypto")).randomUUID();
  const original=process.env.RJ_IRT_CONTROL_KEY;
  process.env.RJ_IRT_CONTROL_KEY=key;
  t.after(()=>{ if(original) process.env.RJ_IRT_CONTROL_KEY=original; else delete process.env.RJ_IRT_CONTROL_KEY; });
  const itemIds=bank.map(q=>q.itemId);
  const signature=computeHmacSha256Hex({purpose:"irt.control.v1",tenant:admin.tenantId,
    bankDigest:computeSha256Hex([setup.bankRevision,bank]),itemIds},key);
  const config={...setup,fixedForm:{itemIds,signature}};
  assert.ok(create.safeParse(config).success);
  assert.equal(create.safeParse({...config,fixedFormItemCount:89}).success,false);
  assert.throws(()=>initialize({...config,fixedForm:{itemIds:itemIds.slice().reverse(),signature}},admin));
  assert.throws(()=>initialize({...config,bankRevision:"changed"},admin));
  let v=initialize(config,admin);
  while(progress(v).next) v=respond(v,answer(progress(v).next!.itemId,v.responses.length%2+1),candidate);
  assert.equal(snapshot(v,candidate).meetsBenchmark,true);
  assert.equal(snapshot(v,candidate).itemsSaved,itemIds.length-v.responses.length);
  assert.equal(snapshot({...v,controlDigest:undefined},candidate).itemsSaved,null);
});

test("F67 paired, prespecified fixed form with strong and weak item banks",async()=>{
  const {createHash}=await import("node:crypto");
  const random=(id:string)=>createHash("sha256").update("reference435:"+id).digest().readUInt32BE(0)/4294967296;
  for(const weak of [false,true]){
    const pool=Array.from({length:80},(_,i)=>({itemId:"q"+i,prompt:"p"+i,options:["A","B","C","D"],answer:1,
      difficultyB:-3+6*random("b"+i),discriminationA:weak?0.45:1.4+random("a"+i)*1.6,guessingC:0.1}));
    // Freeze the control before generating any responses. Same item, same outcome, either arm.
    const control=pool.slice(0,40);
    const count=weak?40:600;
    let length=0,precise=0,fixedSe=0,adaptiveSe=0,qualified=0;
    for(let j=0;j<count;j++){
      const theta=-2+4*random("theta"+j);
      const correct=(q:typeof pool[number])=>random("answers"+j+":"+q.itemId)<
        q.guessingC+(1-q.guessingC)/(1+Math.exp(q.discriminationA*(q.difficultyB-theta)));
      const baseline=estimateEapTheta3PL(control.map(q=>({...q,correct:correct(q)})));
      let v=initialize({...setup,bank:pool,fixedFormItemCount:control.length},actor(201,"OWNER"));
      let p=progress(v);
      while(p.next){
        const q=p.next;
        v=respond(v,answer(q.itemId,correct(q)?1:2),candidate);
        p=progress(v);
      }
      assert.equal(new Set(v.responses.map(r=>r.itemId)).size,v.responses.length);
      length+=p.count;
      fixedSe+=baseline.standardErrorTheta;
      adaptiveSe+=p.standardErrorTheta;
      if(p.standardErrorTheta<0.30){
        precise++;
        if(p.count<=control.length*0.60) qualified++;
      }
    }
    console.info("F67 paired control",JSON.stringify({weak,count,meanItems:length/count,fixedItems:control.length,
      adaptiveMeanSE:adaptiveSe/count,fixedMeanSE:fixedSe/count,precise,qualified}));
    if(weak) { assert.equal(qualified,0); assert.equal(precise,0); }
    else { assert.equal(precise,count); assert.ok(length/count<=24); assert.ok(qualified/count>=0.95); }
  }
});
