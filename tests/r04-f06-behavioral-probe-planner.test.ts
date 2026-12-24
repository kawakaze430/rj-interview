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
