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
