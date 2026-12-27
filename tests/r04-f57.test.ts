import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { actor } from "./review-actors";
import { computePredictiveValidityStats, freeze, ingest, summary } from "../scoring/predictive-validity/post_hire_90_180_day_predictive_validity_tracker_adapter";
import { create } from "../scoring/predictive-validity/post_hire_90_180_day_predictive_validity_tracker_schema";

const sample = Array.from({ length: 50 }, (_,i) => ({ interviewScore: i, hrisPerformanceRating: 1+(i%5) }));
test("F57 reference coefficients, ties and undefined estimates", () => {
  assert.equal(computePredictiveValidityStats(sample.slice(1)),null);
  assert.equal(computePredictiveValidityStats(sample.map(s => ({ ...s, interviewScore: 100 }))),null);
  const stats = computePredictiveValidityStats(sample)!;
  assert.ok(Math.abs(stats.pearsonR - Math.sqrt(24/2499)) < 0.000001);
  assert.equal(stats.spearmanRho,stats.pearsonR);
  assert.ok(stats.pValue > 0.49 && stats.pValue < 0.51 && stats.pearson95[0] < 0);
  const perfect = computePredictiveValidityStats(sample.map(s => ({ ...s, interviewScore: s.hrisPerformanceRating })))!;
  assert.equal(perfect.statisticallySignificant,true);
  assert.equal(perfect.tStatistic,null);
});
test("F57 frozen consent, horizon censoring, withdrawal and stale imports", () => {
  const a = actor(201,"ADMIN"), token = "a".repeat(64);
  const input = create.parse({ cohort: randomUUID(), rubricVersion: randomUUID(), dimension: "SQL", horizonDays: 90,
    interviews: [{ token, score: 65, consent: true }] });
  const change = { id: "x", expectedVersion: 1, action: "join" as const, rubricVersion: input.rubricVersion, version: 2,
    outcomes: [{ token, rating: 4, day: 42, consent: true }] };
  const study = ingest(freeze(input,a), change,a);
  assert.equal(Object.values(study.rows)[0].rating,null);
  assert.equal(summary(study,a).suppressed,true);
  assert.throws(() => ingest(study,change,a));
  assert.throws(() => summary(study,actor(201)));
  const removed = ingest(study,{ ...change, action: "withdraw", token },a);
  assert.deepEqual(removed.rows,{});
  assert.throws(() => ingest(removed,{ ...change, version: 3 },a));
});
