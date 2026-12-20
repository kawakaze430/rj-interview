import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  RATING_DIVERGENCE_THRESHOLD,
  SIGNAL_CONTRADICTION_TABLE_NAME,
  type CreateSignalContradictionParsed,
  type DetectedContradiction,
  type RoundSignal,
  type SignalContradictionPayload,
} from "./multi_round_signal_synthesis_contradiction_detector_schema";

export function createSignalContradictionSupabaseRepository(): CoreStateRepository<SignalContradictionPayload> {
  return createSupabaseStateRepository<SignalContradictionPayload>(SIGNAL_CONTRADICTION_TABLE_NAME);
}

export function detectCrossRoundContradictions(
  signals: RoundSignal[],
  includePolarityConflicts: boolean,
): DetectedContradiction[] {
  const bySkill = new Map<string, RoundSignal[]>();
  for (const sig of signals) {
    const key = sig.skillKey.trim().toLowerCase();
    const list = bySkill.get(key) ?? [];
    list.push(sig);
    bySkill.set(key, list);
  }

  const contradictions: DetectedContradiction[] = [];
  for (const [skillKey, items] of bySkill.entries()) {
    for (let i = 0; i < items.length; i += 1) {
      for (let j = i + 1; j < items.length; j += 1) {
        const a = items[i];
        const b = items[j];
        if (a.roundId === b.roundId) continue;

        const ratingDelta = Number(Math.abs(a.normalizedRating - b.normalizedRating).toFixed(2));
        const polarityConflict =
          includePolarityConflicts &&
          ((a.claimPolarity === "POSITIVE" && b.claimPolarity === "NEGATIVE") ||
            (a.claimPolarity === "NEGATIVE" && b.claimPolarity === "POSITIVE"));

        if (polarityConflict) {
          contradictions.push({
            skillKey,
            contradictionType: "CLAIM_POLARITY_CONFLICT",
            roundAId: a.roundId,
            roundBId: b.roundId,
            ratingDelta,
            timestampASec: a.transcriptTimestampSec,
            timestampBSec: b.transcriptTimestampSec,
            quoteA: a.quoteExcerpt,
            quoteB: b.quoteExcerpt,
          });
        } else if (ratingDelta >= RATING_DIVERGENCE_THRESHOLD) {
          contradictions.push({
            skillKey,
            contradictionType: "SKILL_RATING_DIVERGENCE",
            roundAId: a.roundId,
            roundBId: b.roundId,
            ratingDelta,
            timestampASec: a.transcriptTimestampSec,
            timestampBSec: b.transcriptTimestampSec,
            quoteA: a.quoteExcerpt,
            quoteB: b.quoteExcerpt,
          });
        }
      }
    }
  }
  return contradictions;
}

export function buildSignalContradictionPayload(
  input: CreateSignalContradictionParsed,
  tenantId: string,
  degradedMode: boolean,
): SignalContradictionPayload {
  const contradictions = detectCrossRoundContradictions(input.signals, !degradedMode);
  const uniqueRounds = new Set(input.signals.map((s) => s.roundId));
  const uniqueSkills = new Set(input.signals.map((s) => s.skillKey.trim().toLowerCase()));
  const debriefFocusSkills = Array.from(new Set(contradictions.map((c) => c.skillKey))).sort();

  const synthesisDigestSha256 = computeSha256Hex({
    tenantId,
    candidateLoopId: input.candidateLoopId,
    contradictions,
  });

  return {
    candidateLoopId: input.candidateLoopId,
    synthesisMode: degradedMode
      ? "NUMERIC_DIVERGENCE_ONLY_FALLBACK"
      : "CROSS_ROUND_GRAPH_VERIFIER",
    roundsAnalyzedCount: uniqueRounds.size,
    skillsEvaluatedCount: uniqueSkills.size,
    contradictionsCount: contradictions.length,
    contradictions,
    debriefFocusSkills,
    synthesisDigestSha256,
    degradedMode,
    reviewerNotes: null,
  };
}
