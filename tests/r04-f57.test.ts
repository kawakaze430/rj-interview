import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { computeHmacSha256Hex } from "../core/shared/production_kernel";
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

test("F57 abstains for either constant decimal column without hiding small real differences", () => {
  for (const [x,y] of [[73.1,3.1],[72.1,2.2],[80,3]]) {
    const rows = sample.map(() => ({ interviewScore: x, hrisPerformanceRating: y }));
    assert.equal(computePredictiveValidityStats(rows), null);
    assert.equal(computePredictiveValidityStats(rows.map((r,i) => ({ ...r, interviewScore: i }))), null);
    assert.equal(computePredictiveValidityStats(rows.map((r,i) => ({ ...r, hrisPerformanceRating: 1+i%5 }))), null);
    const small = rows.map((r,i) => ({ interviewScore: r.interviewScore + i*1e-9, hrisPerformanceRating: 1+i/20 }));
    assert.equal(computePredictiveValidityStats(small)?.statisticallySignificant,true);
  }
});

test("F57 R03 disallows wrong windows, suppresses rare questions and recommends only supported reviews", async (t) => {
  const saved = process.env.RJ_R03_OUTCOMES_SECRET;
  const secret = randomUUID();
  process.env.RJ_R03_OUTCOMES_SECRET = secret;
  t.after(() => { if (saved === undefined) delete process.env.RJ_R03_OUTCOMES_SECRET; else process.env.RJ_R03_OUTCOMES_SECRET=saved; });
  const { patch } = await import("../scoring/predictive-validity/post_hire_90_180_day_predictive_validity_tracker_schema");
  const admin = actor(201,"ADMIN"), q = randomUUID(), rare = randomUUID();
  for (const horizonDays of [90,180]) {
    const cohort = randomUUID(), rubricVersion = randomUUID();
    const interviews = Array.from({length:100},(_,i) => ({
      token: i.toString(16).padStart(64,"0"), consent: true, score: i,
      questions: [{ questionId: q, score: i%2 }, ...(i<49 ? [{questionId: rare, score:i}] : [])],
    }));
    const v = freeze(create.parse({cohort,rubricVersion,dimension:"API",horizonDays,interviews}),admin);
    const event = { sentAt:Date.now(), action: "r03", cohort, rubricVersion, version: 1, horizonDays, id: randomUUID(), expectedVersion: 1,
      outcomes: interviews.map((r,i) => ({ token:r.token, consent:true, day:horizonDays, rating:1+Math.floor(i/20) })) };
    const feed = { ...event, signature:computeHmacSha256Hex({ purpose:"r03.outcomes.v1",workspace:admin.tenantId,event },secret) };
    assert.throws(() => ingest(v,patch.parse({...feed,cohort:randomUUID()}),admin));
    assert.throws(() => ingest(v,patch.parse(feed),{...admin,tenantId:randomUUID()}));
    assert.throws(() => ingest(v,patch.parse({...feed,horizonDays:270-horizonDays}),admin));
    const study = ingest(v,patch.parse(feed),admin);
    const report = summary(study,admin);
    assert.ok("result" in report);
    assert.equal(report.result?.statisticallySignificant,true);
    assert.deepEqual(report.questions?.map(r => [r.questionId,r.recommendation]),[[q,"REVIEW_FOR_PRUNING"]]);
    assert.throws(() => ingest(study,patch.parse(feed),admin));
    assert.ok(!JSON.stringify(report).includes(interviews[0].token));
  }
});
