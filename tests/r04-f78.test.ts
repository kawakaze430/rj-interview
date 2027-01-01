import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { actor } from "./review-actors";
import { start, update, metrics } from "../scoring/longitudinal-calibration/longitudinal_talent_graph_outcome_calibration_adapter";
import { create } from "../scoring/longitudinal-calibration/longitudinal_talent_graph_outcome_calibration_schema";

const a = actor(201,"ADMIN");
const observations = Array.from({ length: 50 }, (_,i) => ({ token: String(i).padStart(64,"0"),
  score: 53.5, consent: true as const, exposures: 30, passed: true }));
const input = create.parse({ cohort: randomUUID(), department: "D001", geography: "APAC", baselineRevision: randomUUID(),
  baselineMean: 50, baselineSD: 10, observations });
test("F78 strict threshold, baseline version and aggregate-only responses", () => {
  const v = start(input,a);
  const summary = metrics(v,a);
  assert.equal(summary.sampleSize,50);
  assert.equal(summary.driftAlert,false);
  assert.equal(summary.fatigueRate,1);
  assert.ok(!JSON.stringify(summary).includes(observations[0].token));
  assert.equal(create.safeParse({ ...input, department: "someone@example.test" }).success,false);
  const backfill = { id: "x", expectedVersion: 1, action: "backfill" as const, revision: 2,
    observations: [{ ...observations[0], score: 53.51 }], baselineRevision: v.baselineRevision };
  const next = update(v,backfill,a);
  assert.equal(metrics(next,a).driftAlert,true);
  assert.throws(() => update(next,backfill,a));
  assert.throws(() => update(v,{ ...backfill, baselineRevision: randomUUID() },a));
  const withdrawn = update(v,{ id: "x", expectedVersion: 1, action: "exclude", token: observations[0].token },a);
  assert.deepEqual(metrics(update(withdrawn,backfill,a),a),{ suppressed: true, revision: 2 });
  assert.throws(() => metrics(v,actor(201)));
});

test("F78 disjoint cohorts, strict per-axis thresholds, fatigue suppression and withdrawal",async()=>{
  const {compareCohorts}=await import("../scoring/longitudinal-calibration/longitudinal_talent_graph_outcome_calibration_adapter");
  const {publication,deliver}=await import("../scoring/longitudinal-calibration/delivery");
  const rubric={R001:{mean:50,sd:10},R002:{mean:50,sd:10}};
  const window=(offset:number,score:number)=>start(create.parse({...input,cohort:randomUUID(),rubric,
    observations:observations.map((row,n)=>({...row,token:String(offset+n).padStart(64,"0"),
      vector:{R001:score,...(n?{R002:100}:{})},questions:{Q0001:30,...(n?{Q0002:50}:{})}}))}),a);
  const first=window(0,53.5),last=window(100,46.49);
  const result=compareCohorts([first,last],a);
  assert.equal(result.suppressed,false);
  assert.equal(result.windows?.[0].dimensions?.length,1);
  assert.equal(result.windows?.[0].dimensions?.[0].driftAlert,false);
  assert.equal(result.windows?.[1].dimensions?.[0].driftAlert,true);
  assert.equal(result.windows?.[1].questions?.[0].review,true);
  assert.doesNotMatch(JSON.stringify(result),/R002|Q0002|token|fingerprints|members|[a-f0-9]{64}/);
  assert.equal(compareCohorts([first,window(49,47)],a).suppressed,true);
  assert.throws(()=>compareCohorts([first,{...last,baselineSD:9}],a));
  assert.throws(()=>compareCohorts([first,last],actor(204)));
  const erased=update(first,{action:"exclude",token:observations[0].token,id:"x",expectedVersion:1},a);
  assert.equal(compareCohorts([last,erased],a).suppressed,true);
  const alert=publication(last,a,1,"R07");
  assert.equal(alert.action,"ALERT");
  assert.equal(publication(first,a,1,"R37").action,"REPLACE");
  const retraction=publication(erased,a,2,"R37");
  assert.deepEqual(Object.keys(retraction).sort(),["action","id","key","revision"]);
  assert.equal(retraction.action,"RETRACT");
  const key=randomUUID(),url="https://example.test/bi";
  const {createHmac}=await import("node:crypto");
  await deliver(alert,url,key,async(_,opts)=>{
    const h=new Headers(opts?.headers),raw=String(opts?.body);
    assert.equal(h.get("X-R04-Signature"),createHmac("sha256",key).update(h.get("X-R04-Timestamp")+"."+raw).digest("hex"));
    assert.doesNotMatch(raw,/token|fingerprints|members|R002|Q0002/);
    return Response.json({id:alert.id});
  });
  await assert.rejects(deliver(retraction,url,key,async()=>Response.json({id:alert.id})));
  await assert.rejects(deliver(alert,"http://example.test",key));
});
