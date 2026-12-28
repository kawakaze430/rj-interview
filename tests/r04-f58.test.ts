import assert from "node:assert/strict";
import test from "node:test";
import { actor } from "./review-actors";
import { freeze, compare, decide } from "../scoring/career-ladder-mapper/enterprise_career_ladder_leveling_mapper_l3_l8_adapter";
import { create } from "../scoring/career-ladder-mapper/enterprise_career_ladder_leveling_mapper_l3_l8_schema";

const reviewer = actor(204);
const skill = { skill: "scale", max: 100, bars: [0,55,67,77,85,93] };
const sample = { session: "a", track: "data", target: "L5" as const, reviewer: reviewer.actorId, revision: 1,
  skills: [skill], evidence: [{ skill: "scale", score: 67, revision: 1, source: "round" }] };
test("F58 missing, tied or stale evidence is surfaced for review", () => {
  const v = freeze(sample,actor(201,"OWNER"));
  assert.equal(compare(v).needsManualReview,true);
  assert.equal(compare({ ...v, skills: [skill,{ ...skill,skill: "api" }] }).recommended,null);
  assert.equal(compare({ ...v, evidence: [...v.evidence,{ ...v.evidence[0], score: 66 }] }).recommended,null);
  assert.equal(create.safeParse({ ...sample, revision: 2 }).success,false);
  assert.throws(() => decide(v,{ id: "x", expectedVersion: 1, digest: "stale", level: "L6", rationale: "note" },reviewer));
});
test("F58 compares independent synthetic labels on both sides of every threshold", () => {
  const labels = ["L3","L4","L4","L5","L5","L6","L6","L7","L7","L8"] as const;
  const scores = [54,55,66,67,76,77,84,85,92,93];
  const matches = scores.filter((score,i) => {
    const v = freeze({ ...sample, evidence: [{ ...sample.evidence[0], score }] },actor(201,"ADMIN"));
    return compare(decide(v,{ id: "x", expectedVersion: 1, digest: v.digest, level: labels[i], rationale: "fixture" },reviewer)).agreement;
  });
  assert.equal(matches.length, labels.length);
});

test("F58 blind labels, unambiguous evidence mapping and exact 88 percent gate",async()=>{
  const {agreement,projection}=await import("../scoring/career-ladder-mapper/enterprise_career_ladder_leveling_mapper_l3_l8_adapter");
  const mapped=create.parse({...sample,skills:[{...skill,rubricTags:["systems"]}],
    evidence:[{...sample.evidence[0],skill:"systems"}]});
  const v=freeze(mapped,actor(201,"OWNER"));
  assert.equal(compare(v).recommended,"L5");
  assert.equal("target" in projection(v,reviewer),false);
  assert.equal("recommended" in projection(v,reviewer),false);
  assert.equal(create.safeParse({...mapped,skills:[...mapped.skills,{...skill,skill:"systems"}]}).success,false);
  const rows=Array.from({length:25},(_,i)=>decide({...v,session:String(i)},{
    id:"x",expectedVersion:1,digest:v.digest,level:i<22?"L5":"L6",rationale:"independent"
  },reviewer));
  assert.equal(agreement(rows).meetsTarget,true);
  assert.equal(agreement(rows.slice(1)).meetsTarget,false);
  assert.equal(agreement([...rows,v]).rate,null);
  assert.throws(()=>agreement([rows[0],rows[0]]));
  assert.throws(()=>agreement([rows[0],{...rows[1],digest:"foreign"}]));
  assert.equal(agreement([{...rows[0],evidence:[]}]).abstentions,1);
  assert.throws(()=>freeze({...mapped,r38:{signature:"0".repeat(64)}},actor(201,"OWNER")));
});

test("F58 signed mapping is scoped to the original workspace and evidence",async t=>{
  const {computeHmacSha256Hex}=await import("../core/shared/production_kernel");
  const admin=actor(201,"OWNER"),key=(await import("node:crypto")).randomUUID();
  const old=process.env.RJ_R38_LADDER_KEY;
  process.env.RJ_R38_LADDER_KEY=key;
  t.after(()=>{if(old) process.env.RJ_R38_LADDER_KEY=old; else delete process.env.RJ_R38_LADDER_KEY;});
  const signature=computeHmacSha256Hex({purpose:"ladder.v1",workspace:admin.tenantId,request:sample},key);
  const request=create.parse({...sample,r38:{signature}});
  assert.equal(compare(freeze(request,admin)).recommended,"L5");
  assert.throws(()=>freeze({...request,session:"another"},admin));
  assert.throws(()=>freeze(request,{...admin,tenantId:actor(205).actorId}));
});
