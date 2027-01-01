import { check, requireAdmin, type Actor } from "../../core/review/access";
import { computeSha256Hex } from "../../core/shared/production_kernel";
import type { Setup, Change, Cohort, Sample } from "./longitudinal_talent_graph_outcome_calibration_schema";

function apply(v: Cohort, batch: Setup["observations"], a: Actor) {
  requireAdmin(a);
  const members = { ...v.members };
  const fingerprints={...v.fingerprints};
  for (const row of batch) {
    const key = computeSha256Hex([a.tenantId,v.cohort,row.token]);
    fingerprints[key]=computeSha256Hex(["drift.member.v1",a.tenantId,row.token]);
    if(row.consent)check(Object.keys(row.vector??{}).every(code=>v.rubric?.[code]),"Missing rubric baseline.");
    // A tombstone prevents old source snapshots from undoing an opt-out.
    if (!row.consent) members[key] = null;
    else if (members[key] !== null) members[key] = {
      ...(row.vector ? {vector:row.vector}:{}), ...(row.questions ? {questions:row.questions}:{}),
      points: Math.round(row.score*100), passed: row.passed, fatigued: row.exposures >= 30,
    };
  }
  check(Object.keys(members).length <= 5000, "Start a new cohort window.");
  return { ...v, members, fingerprints };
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
  const dimensions=Object.entries(v.rubric??{}).flatMap(([code,base])=>{
    const values=samples.filter(r=>r.vector?.[code]!==undefined);
    if(values.length<50) return [];
    const total=values.reduce((s,r)=>s+Math.round(r.vector![code]*100),0);
    const diff=total-values.length*Math.round(base.mean*100), sd=values.length*Math.round(base.sd*100);
    return [{code,count:values.length,mean:total/(100*values.length),driftSD:diff/sd,
      driftAlert:Math.abs(diff)*100>35*sd,yieldRate:values.filter(r=>r.passed).length/values.length}];
  });
  const questions=Array.from(new Set(samples.flatMap(r=>Object.keys(r.questions??{})))).sort().flatMap(code=>{
    const values=samples.flatMap(r=>r.questions?.[code]===undefined?[]:[r.questions[code]]);
    if(values.length<50) return [];
    const fatigueRate=values.filter(n=>n>=30).length/values.length;
    return [{code,count:values.length,fatigueRate,review:fatigueRate>=0.5}];
  });
  return { suppressed: false, dimensions,questions, revision: v.revision, department: v.department, geography: v.geography,
    baselineRevision: v.baselineRevision, sampleSize: n, mean: sum/(100*n),
    driftSD: delta/denominator, driftAlert: drift, yieldRate: fraction("passed"), fatigueRate: fraction("fatigued") };
}

export function compareCohorts(rows:Cohort[],a:Actor){
  requireAdmin(a);
  const baseline=rows[0];
  check(rows.length>=2 && new Set(rows.map(v=>v.cohort)).size===rows.length &&
    rows.every(v=>v.baselineRevision===baseline.baselineRevision && v.baselineMean===baseline.baselineMean &&
      v.baselineSD===baseline.baselineSD && computeSha256Hex(v.rubric??{})===computeSha256Hex(baseline.rubric??{})),
    "Select distinct cohorts using the same frozen baseline.");
  const seen=new Set<string>();
  for(const row of rows) for(const key of Object.keys(row.members)){
    const fingerprint=row.fingerprints?.[key];
    if(!fingerprint||seen.has(fingerprint)) return {suppressed:true};
    seen.add(fingerprint);
  }
  const windows=rows.map(v=>metrics(v,a));
  if(windows.some(r=>r.suppressed)) return {suppressed:true};
  const first=windows[0];
  return {suppressed:false,windows,changes:windows.slice(1).map(w=>({
    yieldDelta:w.yieldRate!-first.yieldRate!,driftDelta:w.driftSD!-first.driftSD!,
    dimensions:w.dimensions!.flatMap(axis=>{
      const before=first.dimensions!.find(d=>d.code===axis.code);
      return before ? [{code:axis.code,driftDelta:axis.driftSD-before.driftSD}]:[];
    }),
  }))};
}
