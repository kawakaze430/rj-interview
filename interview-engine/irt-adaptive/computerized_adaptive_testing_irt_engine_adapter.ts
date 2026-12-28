import { check, requireAccess, requireAdmin, type Actor } from "../../core/review/access";
import { computeSha256Hex, computeHmacSha256Hex, timingSafeEqualHex } from "../../core/shared/production_kernel";
import type { Item, Setup, Session, Answer, IrtItemResponse } from "./computerized_adaptive_testing_irt_engine_schema";

const THETA_MIN = -3.5;
const THETA_MAX = 3.5;
const QUADRATURE_POINTS = 29;
const PROBABILITY_EPSILON = 1e-12;

function buildNormalPriorGrid(): Array<{ theta: number; logPrior: number }> {
  const step = (THETA_MAX - THETA_MIN) / (QUADRATURE_POINTS - 1);
  const points: Array<{ theta: number; logPrior: number }> = [];
  for (let i = 0; i < QUADRATURE_POINTS; i += 1) {
    const theta = THETA_MIN + i * step;
    // Standard normal prior N(0, 1); normalizing constant cancels after softmax.
    const logPrior = -0.5 * theta * theta;
    points.push({ theta, logPrior });
  }
  return points;
}

function probability3PL(theta: number, item: Pick<IrtItemResponse,"difficultyB" | "discriminationA" | "guessingC">): number {
  const z = -item.discriminationA * (theta - item.difficultyB);
  const logistic = 1 / (1 + Math.exp(z));
  const raw = item.guessingC + (1 - item.guessingC) * logistic;
  return Math.min(1 - PROBABILITY_EPSILON, Math.max(PROBABILITY_EPSILON, raw));
}

export function estimateEapTheta3PL(responses: readonly IrtItemResponse[]): {
  theta: number;
  standardErrorTheta: number;
} {
  const grid = buildNormalPriorGrid();
  const logPosteriors: number[] = [];
  let maxLogPosterior = Number.NEGATIVE_INFINITY;

  for (const point of grid) {
    let logPost = point.logPrior;
    for (const item of responses) {
      const p = probability3PL(point.theta, item);
      logPost += item.correct ? Math.log(p) : Math.log(1 - p);
    }
    logPosteriors.push(logPost);
    if (logPost > maxLogPosterior) {
      maxLogPosterior = logPost;
    }
  }

  let weightSum = 0;
  const unnormalizedWeights: number[] = [];
  for (const logPost of logPosteriors) {
    const weight = Math.exp(logPost - maxLogPosterior);
    unnormalizedWeights.push(weight);
    weightSum += weight;
  }

  let meanTheta = 0;
  for (let i = 0; i < grid.length; i += 1) {
    meanTheta += (unnormalizedWeights[i] / weightSum) * grid[i].theta;
  }

  let varianceTheta = 0;
  for (let i = 0; i < grid.length; i += 1) {
    const diff = grid[i].theta - meanTheta;
    varianceTheta += (unnormalizedWeights[i] / weightSum) * diff * diff;
  }

  return {
    theta: meanTheta,
    standardErrorTheta: Math.sqrt(Math.max(0, varianceTheta)),
  };
}

export function information(item: Item, theta: number) {
  const p = probability3PL(theta, item);
  const derivative = item.discriminationA * (p - item.guessingC) * (1-p) / (1-item.guessingC);
  return derivative ** 2 / (p * (1-p));
}
export function initialize(input: Setup, a: Actor): Session {
  requireAdmin(a);
  requireAccess(input.participant !== a.actorId);
  const bankDigest=computeSha256Hex([input.bankRevision,input.bank]);
  if(!input.fixedForm) return {...input,bankDigest,responses:[]};
  const {itemIds,signature}=input.fixedForm;
  check(itemIds.length===input.fixedFormItemCount && new Set(itemIds).size===itemIds.length &&
    itemIds.every(id=>input.bank.some(q=>q.itemId===id)),"Invalid fixed form.");
  const key=process.env.RJ_IRT_CONTROL_KEY;
  const control={purpose:"irt.control.v1",tenant:a.tenantId,bankDigest,itemIds};
  requireAccess(!!key && key.length>=32 && timingSafeEqualHex(signature,computeHmacSha256Hex(control,key)));
  return {...input,bankDigest,controlDigest:computeSha256Hex(control),responses:[]};
}
export function progress(v: Session) {
  const estimate = estimateEapTheta3PL(v.responses);
  const exposed = new Set(v.responses.map(r => r.itemId));
  const pool = v.bank.filter(i => !exposed.has(i.itemId));
  const reason = estimate.standardErrorTheta < 0.30 ? "PRECISION" : !pool.length ? "EXHAUSTED" :
    exposed.size >= v.fixedFormItemCount ? "LIMIT" : null;
  const next = reason ? null : pool.reduce((best,i) =>
    information(i,estimate.theta) > information(best,estimate.theta) ? i : best);
  return { ...estimate, next, reason, count: exposed.size };
}
export function respond(v: Session, answer: Answer, a: Actor): Session {
  requireAccess(v.participant === a.actorId);
  const { next } = progress(v);
  check(next && answer.itemId === next.itemId && answer.choice <= next.options.length, "Invalid or expired item.");
  const { itemId, difficultyB, discriminationA, guessingC } = next;
  const now=Date.now();
  const updated:Session={...v,startedAt:v.startedAt??now, responses: [...v.responses, { itemId, difficultyB, discriminationA, guessingC,
    correct: next.answer === answer.choice }] };
  if(progress(updated).reason) updated.finishedAt=now;
  return updated;
}
export function snapshot(v: Session, a: Actor) {
  const { next, count, theta, standardErrorTheta, reason } = progress(v);
  return { model: "3PL-EAP-v1", bankRevision: v.bankRevision, bankDigest: v.bankDigest, count, reason,
    next: next ? { itemId: next.itemId, prompt: next.prompt, options: next.options } : null,
    ...(a.actorId !== v.participant || reason ? { theta, standardErrorTheta,
      controlDigest:v.controlDigest??null,
      itemsSaved: reason === "PRECISION" && v.controlDigest ? v.fixedFormItemCount-count : null,
      meetsBenchmark:reason && v.controlDigest ? reason==="PRECISION" && count*5<=v.fixedFormItemCount*3 : null,
      responseSpanMs:v.startedAt && v.finishedAt ? v.finishedAt-v.startedAt : null } : {}) };
}
