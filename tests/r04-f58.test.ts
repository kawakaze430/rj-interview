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
