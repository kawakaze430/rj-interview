import { check, requireAdmin, type Actor } from "../../core/review/access";
import { computeSha256Hex } from "../../core/shared/production_kernel";
import type { Setup, Change, Cohort, Sample } from "./longitudinal_talent_graph_outcome_calibration_schema";

function apply(v: Cohort, batch: Setup["observations"], a: Actor) {
  requireAdmin(a);
  const members = { ...v.members };
  for (const row of batch) {
    const key = computeSha256Hex([a.tenantId,v.cohort,row.token]);
    // A tombstone prevents old source snapshots from undoing an opt-out.
    if (!row.consent) members[key] = null;
    else if (members[key] !== null) members[key] = {
      points: Math.round(row.score*100), passed: row.passed, fatigued: row.exposures >= 30,
    };
  }
  check(Object.keys(members).length <= 5000, "Start a new cohort window.");
  return { ...v, members };
}
export function start(input: Setup, a: Actor) {
  const { observations, ...meta } = input;
  return apply({ ...meta, revision: 1, members: {} }, observations, a);
}
export function update(v: Cohort, edit: Change, a: Actor) {
  if (edit.action === "exclude") return apply(v,[{ token: edit.token, consent: false }],a);
  check(edit.revision > v.revision && edit.baselineRevision === v.baselineRevision, "Stale or mismatched feed.");
  return apply({ ...v, revision: edit.revision }, edit.observations,a);
}
export function metrics(v: Cohort, a: Actor) {
  requireAdmin(a);
  const samples = Object.values(v.members).filter((r): r is Sample => r !== null);
  const n = samples.length;
  if (n < 50) return { suppressed: true, revision: v.revision };
  const sum = samples.reduce((s,r) => s + r.points,0);
  const delta = sum - n*Math.round(v.baselineMean*100);
  const denominator = n*Math.round(v.baselineSD*100);
  // Cross multiplication keeps equality at 0.35 SD out of the alert set.
  const drift = Math.abs(delta)*100 > 35*denominator;
  const fraction = (key: "passed" | "fatigued") => samples.filter(r => r[key]).length/n;
  return { suppressed: false, revision: v.revision, department: v.department, geography: v.geography,
    baselineRevision: v.baselineRevision, sampleSize: n, mean: sum/(100*n),
    driftSD: delta/denominator, driftAlert: drift, yieldRate: fraction("passed"), fatigueRate: fraction("fatigued") };
}
