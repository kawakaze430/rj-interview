import { requireAdmin, requireAccess, check, type Actor } from "../../core/review/access";
import { computeHmacSha256Hex, timingSafeEqualHex, computeSha256Hex } from "../../core/shared/production_kernel";
import { levels, type Mapping, type Setup, type Edit } from "./enterprise_career_ladder_leveling_mapper_l3_l8_schema";

export function freeze(input: Setup, a: Actor): Mapping {
  requireAdmin(a);
  requireAccess(input.reviewer !== a.actorId);
  if(input.r38) {
    const {r38,...request}=input;
    const key=process.env.RJ_R38_LADDER_KEY;
    requireAccess(!!key && key.length>=32 && timingSafeEqualHex(r38.signature,
      computeHmacSha256Hex({ purpose:"ladder.v1",workspace:a.tenantId,request },key)));
  }
  const digest = computeSha256Hex([a.tenantId, input.track, input.revision, input.skills]);
  return { ...input, decision: null, digest };
}
export function decide(v: Mapping, edit: Edit, a: Actor): Mapping {
  requireAccess(a.actorId === v.reviewer);
  check(!v.decision && edit.digest === v.digest, "This ladder is stale or already reviewed.");
  return { ...v, decision: { level: edit.level, rationale: edit.rationale } };
}
export function compare(v: Mapping) {
  const target = levels.indexOf(v.target);
  const comparisons = v.skills.map(s => {
    const evidence = v.evidence.filter(e => e.skill === s.skill || s.rubricTags?.includes(e.skill));
    const scores = new Set(evidence.map(e => e.score));
    const score = scores.size === 1 ? evidence[0].score : null;
    return { skill: s.skill, max: s.max, score, bar: s.bars[target], gap: score === null ? null : score-s.bars[target],
      source: evidence.map(e => e.source), issue: !scores.size ? "MISSING" : scores.size !== 1 ? "CONFLICT" : null };
  });
  // No averaging away a missing or below-bar competency.
  const level = levels.filter((_,i) => comparisons.every((c,j) => c.score !== null && c.score >= v.skills[j].bars[i])).at(-1) ?? null;
  const uncertain = !level || comparisons.some(c => c.gap !== null && Math.abs(c.gap) <= 0.02*c.max);
  return { track: v.track, revision: v.revision, target: v.target, digest: v.digest, comparisons,
    recommended: level, downLevelRisk: level ? levels.indexOf(level) < target : null,
    needsManualReview: !v.decision && (uncertain || levels.indexOf(level!) !== target),
    decision: v.decision, agreement: v.decision && level ? level === v.decision.level : null };
}

export function projection(v: Mapping,a: Actor) {
  // Keep the reviewer blind to both the requested and proposed level.
  if (a.actorId===v.reviewer && !v.decision) return {
    track:v.track,revision:v.revision,digest:v.digest,skills:v.skills,evidence:v.evidence,
    awaitingIndependentLabel:true,
  };
  return compare(v);
}

export function agreement(rows: Mapping[]) {
  check(rows.length>0 && new Set(rows.map(v=>v.session)).size===rows.length,
    "Select distinct sessions.");
  check(rows.every(v=>v.digest===rows[0].digest),"Use a single ladder revision.");
  let matches=0, abstentions=0, pending=0;
  for(const v of rows){
    if(!v.decision){ pending++; continue; }
    const {recommended}=compare(v);
    if(!recommended) abstentions++;
    else if(recommended===v.decision.level) matches++;
  }
  // Pending labels never qualify. Abstentions count against the full denominator.
  const rate=pending ? null : matches/rows.length;
  return {total:rows.length,matches,abstentions,pending,rate,meetsTarget:rate!==null && rate>=0.88};
}
