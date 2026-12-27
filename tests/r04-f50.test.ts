import assert from "node:assert/strict";
import test from "node:test";
import { actor } from "./review-actors";
import { analyze, view, revise, workflow } from "../scoring/interviewer-coaching/human_interviewer_quality_coaching_analytics_service";

const me = actor(201);
const examples = ["Are you married?", "How old are you?", "Do you have kids?", "What year did you graduate?",
  "Do you have a disability?", "Wouldn’t you agree?", "Aren't you great?", "What religion do you follow?",
  "You would agree with this?", "Any medical condition?", "Your age?", "What is your native language?",
  "Don't you think this works?", "Isn't it true that this was easy?", "Where were you born?", "Any family plans?",
  "When were you born?", "Didn’t you approve?", "Are you pregnant?", "What is your date of birth?"];
const input = { consent: true, interviewSessionId: "s1", expectedRubricDimensions: ["latency"],
  turns: [...examples.map((utterance,i) => ({ turnId: String(i), speaker: "INTERVIEWER", utterance, durationSec: 1 })),
    { turnId: "x", speaker: "CANDIDATE", durationSec: 20, utterance: "My kids", rubricDimensionTag: "latency" }] };
test("F50 synthetic risk fixtures, candidate exclusion and no transcript retention", () => {
  const result = analyze(workflow.create.parse(input), me);
  const digest = result.digest!;
  assert.ok(new Set(digest.flaggedUtterances.map(f => f.turnId)).size / examples.length >= 0.95);
  assert.ok(!digest.flaggedUtterances.some(f => f.turnId === "x"));
  assert.equal(digest.rubricCoveragePct, 0);
  assert.equal(digest.interviewerTalkPct, 50);
  assert.equal(digest.withinPostCallSla, true);
  assert.doesNotMatch(JSON.stringify(result), /How old are you/);
});
test("F50 denies forged owners, non-consensual processing and edits after withdrawal", () => {
  for (const extra of [{ interviewerId: "p" }, { consent: false }, { privateDigestOnly: false }]) {
    assert.equal(workflow.create.safeParse({ ...input, ...extra }).success, false);
  }
  const state = analyze(workflow.create.parse(input), me);
  const edit = { action: "withdraw" as const, id: "x", expectedVersion: 1 };
  assert.throws(() => view(state, actor(204,"ADMIN")));
  assert.throws(() => revise(state, edit, actor(204)));
  const erased = revise(state, edit, me);
  assert.deepEqual(view(erased, me), { withdrawn: true });
  assert.throws(() => revise(erased, edit, me));
});
