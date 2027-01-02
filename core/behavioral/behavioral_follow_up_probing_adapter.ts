import {
  computeSha256Hex,
  TenantCircuitBreaker,
} from "../shared/production_kernel";
import { createAtomicUsageStateRepository } from "../shared/supabase_state_repository";
import type {
  BehavioralProbePlan,
  BehavioralProbingPayload,
  CreateBehavioralProbingInput,
  ProbingFollowUpEntry,
  QueryPlanMetrics,
  RankedProbeQuestion,
  StarCoverageSnapshot,
  StarDimension,
  UpdateBehavioralProbingInput,
} from "./behavioral_follow_up_probing_schema";

export interface ProbeBankEntry {
  probeId: string;
  competency: string;
  targetDimension: StarDimension;
  question: string;
  rationale: string;
  keywords: readonly string[];
  accessTags: readonly string[];
}

const RRF_CONSTANT_K = 60;
const MAX_MEMORY_BOUND_BYTES = 512 * 1024 * 1024;
const ESTIMATED_BYTES_PER_CANDIDATE = 8192;

const PROBE_BANK: readonly ProbeBankEntry[] = [
  {
    probeId: "probe-lead-sit-01",
    competency: "leadership",
    targetDimension: "SITUATION",
    question:
      "What organizational constraints, competing priorities, or team dynamics made this situation particularly high-stakes?",
    rationale: "Clarifies contextual complexity and scope of leadership challenge.",
    keywords: ["team", "stakeholder", "org", "priority", "alignment", "roadmap", "deadline"],
    accessTags: ["standard", "leadership", "management", "engineering", "executive"],
  },
  {
    probeId: "probe-lead-tsk-02",
    competency: "leadership",
    targetDimension: "TASK",
    question:
      "What specific mandate or decision authority did you personally own versus what had to be negotiated with peers?",
    rationale: "Separates individual accountability from shared team responsibility.",
    keywords: ["mandate", "goal", "scope", "ownership", "delegate", "charter", "objective"],
    accessTags: ["standard", "leadership", "management", "engineering"],
  },
  {
    probeId: "probe-lead-act-03",
    competency: "leadership",
    targetDimension: "ACTION",
    question:
      "Walk me through the hardest trade-off you drove—who pushed back, and how did you earn their commitment?",
    rationale: "Probes concrete influence tactics and conflict navigation.",
    keywords: ["trade-off", "pushback", "convinced", "mentored", "escalated", "aligned", "led"],
    accessTags: ["standard", "leadership", "management", "executive"],
  },
  {
    probeId: "probe-lead-res-04",
    competency: "leadership",
    targetDimension: "RESULT",
    question:
      "What measurable business or team health metrics changed after your intervention, and how did those gains hold up a quarter later?",
    rationale: "Verifies durable, quantified leadership impact.",
    keywords: ["metric", "retention", "velocity", "revenue", "sla", "impact", "outcome", "percent"],
    accessTags: ["standard", "leadership", "management", "executive"],
  },
  {
    probeId: "probe-own-sit-01",
    competency: "ownership",
    targetDimension: "SITUATION",
    question:
      "How did you first detect the gap or failure before it became obvious to the rest of the organization?",
    rationale: "Tests proactive problem detection and situational awareness.",
    keywords: ["incident", "outage", "gap", "risk", "customer", "defect", "escalation"],
    accessTags: ["standard", "ownership", "engineering", "product"],
  },
  {
    probeId: "probe-own-tsk-02",
    competency: "ownership",
    targetDimension: "TASK",
    question:
      "Why did this fall outside your immediate job description, and what explicit success criteria did you define?",
    rationale: "Assesses boundary-spanning ownership and clarity of target state.",
    keywords: ["criteria", "responsibility", "target", "boundary", "accountable", "deliverable"],
    accessTags: ["standard", "ownership", "engineering", "product"],
  },
  {
    probeId: "probe-own-act-03",
    competency: "ownership",
    targetDimension: "ACTION",
    question:
      "Which concrete steps did you execute yourself, and what systemic guardrail did you put in place so the issue could not recur?",
    rationale: "Distinguishes heroics from durable root-cause engineering.",
    keywords: ["fixed", "automated", "runbook", "postmortem", "guardrail", "refactored", "shipped"],
    accessTags: ["standard", "ownership", "engineering", "operations"],
  },
  {
    probeId: "probe-own-res-04",
    competency: "ownership",
    targetDimension: "RESULT",
    question:
      "How did you quantify the reduction in recurrence, latency, or customer pain, and what would you do differently next time?",
    rationale: "Validates quantified outcome and reflective learning.",
    keywords: ["reduced", "saved", "latency", "uptime", "error", "lesson", "measured", "percent"],
    accessTags: ["standard", "ownership", "engineering", "operations"],
  },
  {
    probeId: "probe-conf-sit-01",
    competency: "conflict_resolution",
    targetDimension: "SITUATION",
    question:
      "What were the underlying incentives or technical assumptions driving the other party's position?",
    rationale: "Checks empathy and accuracy in diagnosing root disagreement.",
    keywords: ["disagreement", "conflict", "stakeholder", "assumption", "tension", "debate"],
    accessTags: ["standard", "conflict_resolution", "leadership", "collaboration"],
  },
  {
    probeId: "probe-conf-tsk-02",
    competency: "conflict_resolution",
    targetDimension: "TASK",
    question:
      "What shared business or user outcome did both sides still need to protect despite the disagreement?",
    rationale: "Evaluates ability to anchor conflict on objective criteria.",
    keywords: ["shared", "goal", "requirement", "deadline", "quality", "priority"],
    accessTags: ["standard", "conflict_resolution", "collaboration"],
  },
  {
    probeId: "probe-conf-act-03",
    competency: "conflict_resolution",
    targetDimension: "ACTION",
    question:
      "What specific data, prototype, or structured conversation did you use to move the discussion from opinions to a decision?",
    rationale: "Probes evidence-based de-escalation and facilitation.",
    keywords: ["data", "prototype", "meeting", "compromise", "facilitated", "proposal", "review"],
    accessTags: ["standard", "conflict_resolution", "collaboration", "engineering"],
  },
  {
    probeId: "probe-conf-res-04",
    competency: "conflict_resolution",
    targetDimension: "RESULT",
    question:
      "What decision was finalized, and how did your working relationship with that counterpart evolve afterward?",
    rationale: "Verifies both task resolution and long-term relational trust.",
    keywords: ["agreed", "resolved", "trust", "relationship", "outcome", "adopted", "shipped"],
    accessTags: ["standard", "conflict_resolution", "collaboration", "leadership"],
  },
  {
    probeId: "probe-exec-sit-01",
    competency: "execution",
    targetDimension: "SITUATION",
    question:
      "What dependencies, resource bottlenecks, or shifting requirements threatened delivery at the outset?",
    rationale: "Establishes baseline execution difficulty.",
    keywords: ["dependency", "bottleneck", "timeline", "launch", "migration", "scope", "resource"],
    accessTags: ["standard", "execution", "engineering", "product"],
  },
  {
    probeId: "probe-exec-tsk-02",
    competency: "execution",
    targetDimension: "TASK",
    question:
      "How did you break the milestone into critical-path deliverables and explicit cut-lines?",
    rationale: "Probes planning rigor and scope discipline.",
    keywords: ["milestone", "plan", "critical", "cut", "schedule", "backlog", "sprint"],
    accessTags: ["standard", "execution", "engineering", "product"],
  },
  {
    probeId: "probe-exec-act-03",
    competency: "execution",
    targetDimension: "ACTION",
    question:
      "When an unexpected blocker hit mid-flight, what exact re-sequencing or technical mitigation did you implement?",
    rationale: "Tests adaptability and concrete execution under pressure.",
    keywords: ["blocker", "mitigated", "unblocked", "reprioritized", "built", "deployed", "tested"],
    accessTags: ["standard", "execution", "engineering", "operations"],
  },
  {
    probeId: "probe-exec-res-04",
    competency: "execution",
    targetDimension: "RESULT",
    question:
      "Did the delivery hit its target date and quality bar, and what concrete numbers proved adoption or reliability?",
    rationale: "Confirms verifiable delivery outcomes.",
    keywords: ["launched", "adoption", "on-time", "reliability", "throughput", "revenue", "zero"],
    accessTags: ["standard", "execution", "engineering", "product"],
  },
  {
    probeId: "probe-amb-sit-01",
    competency: "ambiguity",
    targetDimension: "SITUATION",
    question:
      "Which critical facts were unknown when you started, and why couldn't the team wait for complete information?",
    rationale: "Clarifies degree of ambiguity and urgency.",
    keywords: ["unclear", "ambiguous", "unknown", "exploratory", "greenfield", "hypothesis"],
    accessTags: ["standard", "ambiguity", "product", "engineering", "leadership"],
  },
  {
    probeId: "probe-amb-tsk-02",
    competency: "ambiguity",
    targetDimension: "TASK",
    question:
      "How did you frame the core hypothesis and define what 'good enough to proceed' looked like?",
    rationale: "Checks structured framing under uncertainty.",
    keywords: ["hypothesis", "framework", "define", "criteria", "decision", "experiment"],
    accessTags: ["standard", "ambiguity", "product", "engineering"],
  },
  {
    probeId: "probe-amb-act-03",
    competency: "ambiguity",
    targetDimension: "ACTION",
    question:
      "What rapid experiments, user checks, or reversible bets did you run to shrink uncertainty?",
    rationale: "Probes iterative validation and risk management.",
    keywords: ["experiment", "validated", "tested", "iterated", "interviewed", "measured", "spike"],
    accessTags: ["standard", "ambiguity", "product", "engineering"],
  },
  {
    probeId: "probe-amb-res-04",
    competency: "ambiguity",
    targetDimension: "RESULT",
    question:
      "Which initial assumption turned out to be wrong, and how did your pivot change the final outcome?",
    rationale: "Verifies intellectual honesty and measurable impact of learning.",
    keywords: ["pivot", "learned", "result", "impact", "validated", "improved", "outcome"],
    accessTags: ["standard", "ambiguity", "product", "leadership"],
  },
  {
    probeId: "probe-gen-sit-01",
    competency: "general",
    targetDimension: "SITUATION",
    question:
      "Can you anchor the exact scope—team size, timeline, and what was at risk if nothing changed?",
    rationale: "Baseline fallback probe for missing Situation context.",
    keywords: ["context", "background", "team", "timeline", "problem", "project"],
    accessTags: ["standard", "general", "public"],
  },
  {
    probeId: "probe-gen-tsk-02",
    competency: "general",
    targetDimension: "TASK",
    question:
      "What was your specific role and the measurable objective you were personally accountable for?",
    rationale: "Baseline fallback probe for missing Task ownership.",
    keywords: ["role", "goal", "objective", "responsible", "assigned", "target"],
    accessTags: ["standard", "general", "public"],
  },
  {
    probeId: "probe-gen-act-03",
    competency: "general",
    targetDimension: "ACTION",
    question:
      "Focusing on 'I' rather than 'we', what were the two most consequential actions you personally executed?",
    rationale: "Baseline fallback probe to isolate individual Action.",
    keywords: ["built", "designed", "implemented", "drove", "decided", "created", "led"],
    accessTags: ["standard", "general", "public"],
  },
  {
    probeId: "probe-gen-res-04",
    competency: "general",
    targetDimension: "RESULT",
    question:
      "What concrete before-and-after metrics or stakeholder feedback verified that your approach succeeded?",
    rationale: "Baseline fallback probe for missing quantified Result.",
    keywords: ["metric", "result", "impact", "improved", "reduced", "increased", "feedback"],
    accessTags: ["standard", "general", "public"],
  },
];

const STAR_CUES: Record<StarDimension, readonly string[]> = {
  SITUATION: [
    "when",
    "during",
    "context",
    "background",
    "quarter",
    "team",
    "project",
    "outage",
    "customer",
    "legacy",
    "bottleneck",
    "conflict",
  ],
  TASK: [
    "goal",
    "objective",
    "responsible",
    "owned",
    "mandate",
    "target",
    "needed",
    "task",
    "requirement",
    "deadline",
    "scope",
    "criteria",
  ],
  ACTION: [
    "i built",
    "i designed",
    "i led",
    "i implemented",
    "i created",
    "i drove",
    "i proposed",
    "i refactored",
    "i facilitated",
    "i migrated",
    "i automated",
    "decided",
    "executed",
    "negotiated",
  ],
  RESULT: [
    "%",
    "percent",
    "reduced",
    "increased",
    "saved",
    "improved",
    "revenue",
    "latency",
    "uptime",
    "outcome",
    "impact",
    "result",
    "adopted",
    "launched",
  ],
};

function normalizeToken(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

function tokenizeText(text: string): string[] {
  const cleaned = text.toLowerCase().replace(/[^a-z0-9%]+/g, " ").trim();
  if (!cleaned) return [];
  const raw = cleaned.split(/\s+/);
  const seen: Record<string, true> = {};
  const unique: string[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const token = raw[i];
    if (token.length >= 2 && !seen[token]) {
      seen[token] = true;
      unique.push(token);
    }
  }
  return unique;
}

const NON_WORD_CHARS = new RegExp("[^\\p{L}\\p{M}\\p{N}]+", "gu");

function normalizeStarEvidence(text: string): string {
  // Keep sentence and turn boundaries. A cue phrase cannot span two separate answers.
  return text.toLowerCase().split(/[.!?;\n]+/g).map(
    (clause) => ` ${clause.replace(NON_WORD_CHARS, " ").trim()} `,
  ).join("|");
}

function computeDimensionScore(
  evidence: string,
  hasNumericPercent: boolean,
  cues: readonly string[],
): number {
  let hits = 0;
  for (const cue of cues) {
    if (cue === "%" ? hasNumericPercent : evidence.includes(` ${cue} `)) hits += 1;
  }
  return Number(Math.min(1, hits / 3).toFixed(2));
}

function analyzeStarCoverage(
  combinedAnswer: string,
  candidateSignals: readonly string[],
): StarCoverageSnapshot {
  const source = [combinedAnswer, ...candidateSignals].join("\n");
  const evidence = normalizeStarEvidence(source);
  const hasNumericPercent = /\d[ \t]*%/.test(source);
  const situation = computeDimensionScore(evidence, hasNumericPercent, STAR_CUES.SITUATION);
  const task = computeDimensionScore(evidence, hasNumericPercent, STAR_CUES.TASK);
  const action = computeDimensionScore(evidence, hasNumericPercent, STAR_CUES.ACTION);
  const result = computeDimensionScore(evidence, hasNumericPercent, STAR_CUES.RESULT);

  const pairs: Array<{ dim: StarDimension; score: number }> = [
    { dim: "SITUATION", score: situation },
    { dim: "TASK", score: task },
    { dim: "ACTION", score: action },
    { dim: "RESULT", score: result },
  ];

  pairs.sort((a, b) => a.score - b.score);
  const missingDimensions: StarDimension[] = [];
  for (let i = 0; i < pairs.length; i += 1) {
    if (pairs[i].score < 0.67) {
      missingDimensions.push(pairs[i].dim);
    }
  }

  return {
    situation,
    task,
    action,
    result,
    missingDimensions,
  };
}

function applyPredicatePushdown(
  competency: string,
  accessBitmapTags: readonly string[],
  bank: readonly ProbeBankEntry[],
): { candidates: ProbeBankEntry[]; activeBitmap: string[] } {
  const normalizedComp = normalizeToken(competency);
  const normalizedBitmap = accessBitmapTags
    .map((tag) => normalizeToken(tag))
    .filter((tag) => tag.length > 0);

  const compFiltered = bank.filter(
    (entry) =>
      entry.competency === normalizedComp || entry.competency === "general",
  );
  const baseCandidates = compFiltered;

  if (normalizedBitmap.length === 0) {
    return { candidates: baseCandidates, activeBitmap: [] };
  }

  const bitmapFiltered = baseCandidates.filter((entry) => {
    for (let i = 0; i < entry.accessTags.length; i += 1) {
      if (normalizedBitmap.indexOf(entry.accessTags[i]) !== -1) {
        return true;
      }
    }
    return false;
  });

  return { candidates: bitmapFiltered, activeBitmap: normalizedBitmap };
}

function computeLexicalRelevance(
  entry: ProbeBankEntry,
  answerTokens: readonly string[],
  competencyNormalized: string,
): number {
  let overlap = 0;
  for (let i = 0; i < entry.keywords.length; i += 1) {
    if (answerTokens.indexOf(entry.keywords[i]) !== -1) {
      overlap += 1;
    }
  }
  const competencyBoost = entry.competency === competencyNormalized ? 1.5 : 0.25;
  return overlap + competencyBoost;
}

function getDimensionCoverage(
  coverage: StarCoverageSnapshot,
  dimension: StarDimension,
): number {
  switch (dimension) {
    case "SITUATION":
      return coverage.situation;
    case "TASK":
      return coverage.task;
    case "ACTION":
      return coverage.action;
    case "RESULT":
      return coverage.result;
  }
}

function buildProbePlan(params: {
  sources: readonly ProbeBankEntry[];
  sessionId: string;
  competency: string;
  combinedAnswer: string;
  candidateSignals: readonly string[];
  maxFollowUps: number;
  accessBitmapTags: readonly string[];
  degradedMode: boolean;
  fallbackReason?: string;
}): BehavioralProbePlan {
  const starCoverage = analyzeStarCoverage(
    params.combinedAnswer,
    params.candidateSignals,
  );
  const bank = [...PROBE_BANK, ...params.sources];
  const { candidates, activeBitmap } = applyPredicatePushdown(
    params.competency,
    params.accessBitmapTags,
    bank,
  );

  const normalizedComp = normalizeToken(params.competency);
  const answerTokens = tokenizeText(
    `${params.combinedAnswer} ${params.candidateSignals.join(" ")}`,
  );

  const lexicalScored = candidates.map((entry) => ({
    entry,
    score: computeLexicalRelevance(entry, answerTokens, normalizedComp),
  }));
  lexicalScored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.entry.probeId.localeCompare(b.entry.probeId);
  });

  const lexicalRankMap: Record<string, number> = {};
  for (let i = 0; i < lexicalScored.length; i += 1) {
    lexicalRankMap[lexicalScored[i].entry.probeId] = i + 1;
  }

  const starGapScored = candidates.map((entry) => ({
    entry,
    gapScore: Number(
      (1 - getDimensionCoverage(starCoverage, entry.targetDimension)).toFixed(4),
    ),
  }));
  starGapScored.sort((a, b) => {
    if (b.gapScore !== a.gapScore) return b.gapScore - a.gapScore;
    return a.entry.probeId.localeCompare(b.entry.probeId);
  });

  const starGapRankMap: Record<string, number> = {};
  for (let i = 0; i < starGapScored.length; i += 1) {
    starGapRankMap[starGapScored[i].entry.probeId] = i + 1;
  }

  const intent = concepts(answerTokens);
  const semantic = candidates.map(entry => {
    const vector = concepts([...entry.keywords, ...tokenizeText(entry.question)]);
    const overlap = vector.filter(term => intent.includes(term)).length;
    return { entry, score: overlap / Math.sqrt(Math.max(1, intent.length * vector.length)) };
  }).sort((a,b) => b.score - a.score || a.entry.probeId.localeCompare(b.entry.probeId));

  const fused: RankedProbeQuestion[] = candidates.map((entry) => {
    const lexicalRank = lexicalRankMap[entry.probeId] ?? candidates.length;
    const starGapRank = starGapRankMap[entry.probeId] ?? candidates.length;
    const semanticRank = semantic.findIndex(item => item.entry === entry) + 1;
    const rrfScore = Number(
      (
        1 / (RRF_CONSTANT_K + lexicalRank) +
        1 / (RRF_CONSTANT_K + starGapRank) +
        (semantic[semanticRank - 1].score > 0 ? 1 / (RRF_CONSTANT_K + semanticRank) : 0)
      ).toFixed(6),
    );
    return {
      probeId: entry.probeId,
      competency: entry.competency,
      targetDimension: entry.targetDimension,
      question: entry.question,
      rationale: entry.rationale,
      lexicalRank,
      starGapRank,
      semanticRank,
      rrfScore,
      accessTags: entry.accessTags.slice(),
    };
  });

  fused.sort((a, b) => {
    if (b.rrfScore !== a.rrfScore) return b.rrfScore - a.rrfScore;
    return a.probeId.localeCompare(b.probeId);
  });

  const effectiveLimit = params.degradedMode
    ? Math.min(params.maxFollowUps, 2)
    : params.maxFollowUps;
  const rankedProbes = fused.slice(0, effectiveLimit);

  const totalBankSize = bank.length;
  const postPredicateCount = candidates.length;
  const predicatePushdownRatio = Number(
    (postPredicateCount / Math.max(1, totalBankSize)).toFixed(4),
  );
  const estimatedCostUnits = Number(
    (
      postPredicateCount * 0.35 +
      rankedProbes.length * (params.degradedMode ? 0.5 : 1.0)
    ).toFixed(2),
  );
  const memoryBoundBytes = Math.min(
    MAX_MEMORY_BOUND_BYTES,
    postPredicateCount * ESTIMATED_BYTES_PER_CANDIDATE +
      params.combinedAnswer.length,
  );

  const queryPlan: QueryPlanMetrics = {
    totalBankSize,
    postPredicateCount,
    predicatePushdownRatio,
    estimatedCostUnits,
    memoryBoundBytes,
    rrfConstantK: RRF_CONSTANT_K,
    activeAccessBitmap: activeBitmap,
  };

  const planId = `plan_${computeSha256Hex({
    sessionId: params.sessionId,
    competency: normalizedComp,
    probes: rankedProbes.map((p) => p.probeId),
    degradedMode: params.degradedMode,
  }).slice(0, 16)}`;

  return {
    planId,
    competency: params.competency,
    starCoverage,
    rankedProbes,
    queryPlan,
    degradedMode: params.degradedMode,
    fallbackReason: params.degradedMode
      ? (params.fallbackReason ?? "CIRCUIT_BREAKER_DEGRADED")
      : null,
  };
}

export function createBehavioralProbingSupabaseRepository() {
  return createAtomicUsageStateRepository<BehavioralProbingPayload>(
    "rj_interview_core_f06_state_f06",
  );
}

export function planBehavioralProbes(
  input: CreateBehavioralProbingInput,
  degradedMode: boolean,
  fallbackReason?: string,
  sources: readonly ProbeBankEntry[] = [],
): BehavioralProbingPayload {
  const accessBitmapTags = input.accessBitmapTags ?? [];
  const plan = buildProbePlan({
    sources,
    sessionId: input.sessionId,
    competency: input.competency,
    combinedAnswer: input.candidateAnswer,
    candidateSignals: input.candidateSignals,
    maxFollowUps: input.maxFollowUps,
    accessBitmapTags,
    degradedMode,
    fallbackReason,
  });

  return {
    featureId: "R04-F06",
    sessionId: input.sessionId,
    competency: input.competency,
    candidateAnswer: input.candidateAnswer,
    candidateSignals: input.candidateSignals.slice(),
    maxFollowUps: input.maxFollowUps,
    accessBitmapTags: accessBitmapTags.slice(),
    plan,
    followUpHistory: [],
    reviewerNotes: null,
    degradedMode,
    fallbackReason: plan.fallbackReason,
  };
}

export function advanceBehavioralProbes(
  existing: BehavioralProbingPayload,
  input: UpdateBehavioralProbingInput,
  degradedMode: boolean,
  fallbackReason?: string,
  sources: readonly ProbeBankEntry[] = [],
): BehavioralProbingPayload {
  const nextHistory: ProbingFollowUpEntry[] = existing.followUpHistory.slice();
  if (
    input.candidateFollowUpAnswer !== undefined ||
    input.reviewerNotes !== undefined
  ) {
    nextHistory.push({
      round: nextHistory.length + 1,
      candidateFollowUpAnswer: input.candidateFollowUpAnswer ?? null,
      reviewerNotes: input.reviewerNotes ?? null,
      recordedAt: new Date().toISOString(),
    });
  }

  const answerSegments: string[] = [existing.candidateAnswer];
  for (let i = 0; i < nextHistory.length; i += 1) {
    const segment = nextHistory[i].candidateFollowUpAnswer;
    if (segment) {
      answerSegments.push(segment);
    }
  }

  const updatedPlan = buildProbePlan({
    sources,
    sessionId: existing.sessionId,
    competency: existing.competency,
    combinedAnswer: answerSegments.join("\n"),
    candidateSignals: existing.candidateSignals,
    maxFollowUps: existing.maxFollowUps,
    accessBitmapTags: existing.accessBitmapTags,
    degradedMode,
    fallbackReason,
  });

  return {
    featureId: "R04-F06",
    sessionId: existing.sessionId,
    competency: existing.competency,
    candidateAnswer: existing.candidateAnswer,
    candidateSignals: existing.candidateSignals.slice(),
    maxFollowUps: existing.maxFollowUps,
    accessBitmapTags: existing.accessBitmapTags.slice(),
    plan: updatedPlan,
    followUpHistory: nextHistory,
    reviewerNotes:
      input.reviewerNotes !== undefined
        ? input.reviewerNotes
        : existing.reviewerNotes,
    degradedMode,
    fallbackReason: updatedPlan.fallbackReason,
  };
}

const RELATED = [
  ["incident", "outage", "failure", "downtime", "recovery", "reliability"],
  ["latency", "slow", "performance", "throughput", "speed", "delay"],
  ["stakeholder", "team", "collaboration", "alignment", "influence"],
  ["conflict", "tension", "pushback", "disagreement", "negotiated"],
  ["owner", "owned", "accountable", "responsible", "ownership", "mandate"],
  ["metric", "measured", "result", "outcome", "impact", "percent"],
  ["risk", "constraint", "tradeoff", "priority", "deadline"],
  ["automated", "automation", "guardrail", "prevention", "runbook"],
];

function concepts(tokens: readonly string[]) {
  return RELATED.filter(group => group.some(term => tokens.includes(term))).map(group => group[0]);
}

const retrieval = TenantCircuitBreaker.shared("behavioral.probe_search");

export async function retrieveProbes(
  tenantId: string, actorId: string, competency: string, evidence: string,
): Promise<ProbeBankEntry[]> {
  return retrieval.run(tenantId, async () => {
    const { supabaseAdmin } = await import("@/lib/supabase/admin");
    const terms = tokenizeText(evidence).slice(0, 64);
    const expanded = RELATED.filter(group => group.some(word => terms.includes(word))).flat();
    const { data, error } = await supabaseAdmin.rpc("r04_f06_probe_search", {
      p_tenant: tenantId, p_actor: actorId, p_competency: normalizeToken(competency),
      p_terms: terms, p_related: expanded,
    }).abortSignal(AbortSignal.timeout(350));
    if (error || !Array.isArray(data)) throw new Error("Question search unavailable");
    return data.map(row => ({
      probeId: "private-" + row.id, competency: row.competency, question: row.question,
      targetDimension: row.dimension, rationale: row.rationale,
      keywords: tokenizeText(row.question + " " + row.rationale), accessTags: ["standard"],
    }));
  });
}
