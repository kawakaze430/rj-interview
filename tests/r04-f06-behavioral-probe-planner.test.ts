import { filters, pageCursor } from "../core/behavioral/behavioral_follow_up_probing_service";
import { CreateBehavioralProbingSchema } from "../core/behavioral/behavioral_follow_up_probing_schema";
import { GET } from "../src/app/api/v2/rj_interview/behavioral-follow-up-probing/route";
import assert from "node:assert/strict";
import test from "node:test";
import { advanceBehavioralProbes, planBehavioralProbes } from "../core/behavioral/behavioral_follow_up_probing_adapter";
import type { CreateBehavioralProbingInput } from "../core/behavioral/behavioral_follow_up_probing_schema";

const example: CreateBehavioralProbingInput = {
  sessionId: "synthetic", competency: "execution", candidateAnswer: "A steam-powered multitasker deprojected microtasks.",
  candidateSignals: [], maxFollowUps: 5,
};

test("STAR cues match whole words, not substrings", () => {
  const { starCoverage } = planBehavioralProbes(example, false).plan;
  assert.equal(starCoverage.situation, 0);
  assert.equal(starCoverage.task, 0);
  assert.deepEqual(starCoverage.missingDimensions, ["SITUATION", "TASK", "ACTION", "RESULT"]);
});

test("normalizes word spacing but does not join clues across signals", () => {
  const split = planBehavioralProbes({ ...example, candidateSignals: ["I", "built"] }, false);
  assert.equal(split.plan.starCoverage.action, 0);
  const whole = planBehavioralProbes({ ...example, candidateSignals: ["I    BUILT a queue."] }, false);
  assert.ok(whole.plan.starCoverage.action > 0);
});

test("measured results update a later round without crediting a bare percent symbol", () => {
  const initial = planBehavioralProbes({ ...example, candidateAnswer: "The document includes a % symbol." }, false);
  assert.equal(initial.plan.starCoverage.result, 0);
  const next = advanceBehavioralProbes(initial, { id: "e17d87dc-5834-4873-881a-f1699a814a8d",
    expectedVersion: 1, candidateFollowUpAnswer: "I built a queue, reduced latency by 25%." }, false);
  assert.equal(next.followUpHistory.length, 1);
  assert.ok(next.plan.starCoverage.action > 0);
  assert.equal(next.plan.starCoverage.result, 1);
  assert.ok(!next.plan.starCoverage.missingDimensions.includes("RESULT"));
});

test("tag-filtered ranking and the fallback cap are deterministic", () => {
  const input = { ...example, accessBitmapTags: ["engineering"] };
  const one = planBehavioralProbes(input, true, "TEST_FALLBACK");
  const two = planBehavioralProbes(input, true, "TEST_FALLBACK");
  assert.equal(one.plan.planId, two.plan.planId);
  assert.deepEqual(one.plan.rankedProbes, two.plan.rankedProbes);
  assert.ok(one.plan.rankedProbes.length > 0 && one.plan.rankedProbes.length <= 2);
  assert.ok(one.plan.rankedProbes.every(probe => probe.accessTags.includes("engineering")));
});


test("an empty access intersection never widens to the general bank", () => {
  const hidden = planBehavioralProbes({...example,accessBitmapTags:["restricted"]},false);
  assert.deepEqual(hidden.plan.rankedProbes,[]);
  assert.equal(hidden.plan.queryPlan.postPredicateCount,0);
});

test("private questions join the public bank only within competency and source scope", () => {
  const question = {probeId:"private-id",competency:"negotiation",targetDimension:"TASK" as const,
    question:"How did you meet the deadline?",rationale:"Test priority",keywords:["deadline"],accessTags:["standard"]};
  const ranked = planBehavioralProbes({...example,competency:"negotiation",candidateSignals:["priority"]},false,undefined,[question]);
  assert.ok(ranked.plan.rankedProbes.some(probe => probe.probeId === "private-id" && probe.semanticRank > 0));
  const limited = planBehavioralProbes({...example,competency:"negotiation",accessBitmapTags:["public"]},false,undefined,[question]);
  assert.ok(limited.plan.rankedProbes.every(probe => probe.probeId !== "private-id"));
});

test("v1 pagination rejects duplicate, malformed and out-of-scope cursors", async () => {
  const response = await GET(new Request("https://local.example/probes?cursor=one&cursor=two"));
  assert.equal(response.status,400);
  assert.equal(response.headers.get("cache-control"),"no-store");
  const token = Buffer.from(JSON.stringify({v:1,id:"e17d87dc-5834-4873-881a-f1699a814a8d",
    at:"2026-12-24T01:02:03.000Z",scope:"one"})).toString("base64url");
  assert.equal(pageCursor(token,"one").v,1);
  assert.throws(() => pageCursor(token,"two"));
  assert.throws(() => pageCursor("invalid","one"));
  assert.equal(filters.safeParse({limit:"101"}).success,false);
  assert.equal(CreateBehavioralProbingSchema.safeParse({...example,schemaVersion:2}).success,false);
});
