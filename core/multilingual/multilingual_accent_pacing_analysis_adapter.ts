import type { PacingEvidence } from "./r38-pacing";
import {
  computeHmacSha256Hex,
  DomainError,
  type CoreStateRepository,
} from "../shared/production_kernel";
import { createAtomicUsageStateRepository } from "../shared/supabase_state_repository";
import type {
  AccentPacingPayload,
  CreateAccentPacingInput,
  PacingBand,
  PauseEvent,
  SourceSpanGrounding,
  WebhookSignatureMetadata,
} from "./multilingual_accent_pacing_analysis_schema";

interface LocalePacingProfile {
  minWpm: number;
  maxWpm: number;
  fillerPatterns: RegExp[];
  hedgingPatterns: RegExp[];
}

const ENGLISH_PROFILE: LocalePacingProfile = {
  minWpm: 115,
  maxWpm: 165,
  fillerPatterns: [
    /\b(?:um+|uh+|er+|ah+|hmm+)\b/gi,
    /\b(?:you know|i mean|sort of|kind of|basically|actually|literally|like)\b/gi,
  ],
  hedgingPatterns: [
    /\b(?:i think maybe|i guess|probably|perhaps|not really sure|might be wrong|possibly|more or less|i suppose)\b/gi,
  ],
};

const SPANISH_PROFILE: LocalePacingProfile = {
  minWpm: 125,
  maxWpm: 180,
  fillerPatterns: [
    /\b(?:eh+|este|pues|o sea|bueno|entonces|digamos|como que)\b/gi,
  ],
  hedgingPatterns: [
    /\b(?:creo que tal vez|quiz[aá]s|tal vez|no estoy seguro|no estoy segura|supongo|posiblemente|puede que)\b/gi,
  ],
};

const FRENCH_PROFILE: LocalePacingProfile = {
  minWpm: 120,
  maxWpm: 175,
  fillerPatterns: [
    /\b(?:euh+|ben|du coup|en fait|genre|bah|voil[aà]|disons)\b/gi,
  ],
  hedgingPatterns: [
    /\b(?:je pense que peut-[eê]tre|peut-[eê]tre|je ne suis pas s[uû]r|je ne suis pas s[uû]re|je suppose|probablement)\b/gi,
  ],
};

const HINDI_PROFILE: LocalePacingProfile = {
  minWpm: 110,
  maxWpm: 160,
  fillerPatterns: [
    /\b(?:um+|uh+|matlab|accha|achha|toh|yaar|basically|actually)\b/gi,
    new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}_])(?:मतलब|अच्छा|तो)(?![\p{L}\p{M}\p{N}_])`, "gu"),
  ],
  hedgingPatterns: [
    /\b(?:shayad|mujhe lagta hai|pakka nahi|probably|maybe|i think)\b/gi,
    new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}_])(?:शायद|मुझे लगता है|पक्का नहीं)(?![\p{L}\p{M}\p{N}_])`, "gu"),
  ],
};

const GERMAN_PROFILE: LocalePacingProfile = {
  minWpm: 110,
  maxWpm: 160,
  fillerPatterns: [/\b(?:[aä]hm+|[aä]h+|also|halt|irgendwie|quasi|sozusagen)\b/gi],
  hedgingPatterns: [
    /\b(?:vielleicht|wahrscheinlich|ich glaube|nicht ganz sicher|vermutlich)\b/gi,
  ],
};

const PORTUGUESE_PROFILE: LocalePacingProfile = {
  minWpm: 120,
  maxWpm: 175,
  fillerPatterns: [/\b(?:[eé]h+|tipo|ent[aã]o|assim|n[eé]|bom|basicamente)\b/gi],
  hedgingPatterns: [
    /\b(?:talvez|provavelmente|acho que|n[aã]o tenho certeza|suponho)\b/gi,
  ],
};

const FALLBACK_FILLER_PATTERN =
  /\b(?:um+|uh+|er+|ah+|euh+|este|matlab|basically|actually|you know)\b/gi;

function resolveLocaleProfile(locale: string): LocalePacingProfile {
  const language = locale.trim().toLowerCase().split("-")[0] ?? "en";
  switch (language) {
    case "es":
      return SPANISH_PROFILE;
    case "fr":
      return FRENCH_PROFILE;
    case "hi":
      return HINDI_PROFILE;
    case "de":
      return GERMAN_PROFILE;
    case "pt":
      return PORTUGUESE_PROFILE;
    case "en":
    default:
      return ENGLISH_PROFILE;
  }
}

function roundTo(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function createWordCounter(locale: string): (text: string) => number {
  // Some supported transcripts omit spaces between words. Count linguistic
  // segments, not whitespace, and leave original transcript offsets unchanged.
  let segmenter: Intl.Segmenter;
  try {
    segmenter = new Intl.Segmenter(locale, { granularity: "word" });
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    segmenter = new Intl.Segmenter("und", { granularity: "word" });
  }
  return (text) => {
    let count = 0;
    for (const segment of segmenter.segment(text)) {
      if (segment.isWordLike) count += 1;
    }
    return count;
  };
}

function computePauseRatio(
  pauseEvents: PauseEvent[],
  durationSeconds: number,
): number {
  if (pauseEvents.length === 0 || durationSeconds <= 0) {
    return 0;
  }

  const durationMs = durationSeconds * 1000;
  const clampedIntervals = pauseEvents
    .map((event) => ({
      startMs: clamp(event.startMs, 0, durationMs),
      endMs: clamp(event.endMs, 0, durationMs),
    }))
    .filter((event) => event.endMs > event.startMs)
    .sort((a, b) => a.startMs - b.startMs);

  if (clampedIntervals.length === 0) {
    return 0;
  }

  let totalPauseMs = 0;
  let currentStart = clampedIntervals[0].startMs;
  let currentEnd = clampedIntervals[0].endMs;

  for (let i = 1; i < clampedIntervals.length; i += 1) {
    const next = clampedIntervals[i];
    if (next.startMs <= currentEnd) {
      currentEnd = Math.max(currentEnd, next.endMs);
    } else {
      totalPauseMs += currentEnd - currentStart;
      currentStart = next.startMs;
      currentEnd = next.endMs;
    }
  }
  totalPauseMs += currentEnd - currentStart;

  return roundTo(clamp(totalPauseMs / durationMs, 0, 1), 4);
}

function collectPatternSpans(
  transcript: string,
  patterns: RegExp[],
  issueType: SourceSpanGrounding["issueType"],
): SourceSpanGrounding[] {
  const spans: SourceSpanGrounding[] = [];
  const seen = new Set<string>();

  for (const sourcePattern of patterns) {
    const flags = sourcePattern.flags.includes("g")
      ? sourcePattern.flags
      : `${sourcePattern.flags}g`;
    const regex = new RegExp(sourcePattern.source, flags);
    let match: RegExpExecArray | null = regex.exec(transcript);

    while (match !== null) {
      const matchedText = match[0];
      if (matchedText.length > 0) {
        const startOffset = match.index;
        const endOffset = startOffset + matchedText.length;
        const key = `${issueType}:${startOffset}:${endOffset}`;
        if (!seen.has(key)) {
          seen.add(key);
          spans.push({
            startOffset,
            endOffset,
            quote: transcript.slice(startOffset, endOffset),
            issueType,
          });
        }
      } else {
        regex.lastIndex += 1;
      }
      match = regex.exec(transcript);
    }
  }

  return spans;
}

function collectRunOnClauseSpans(
  transcript: string,
  countWords: (text: string) => number,
  minWordsForRunOn = 30,
): SourceSpanGrounding[] {
  const spans: SourceSpanGrounding[] = [];
  const boundaryRegex = /[^.!?。！？।॥\n]+/gu;
  let match: RegExpExecArray | null = boundaryRegex.exec(transcript);

  while (match !== null) {
    const rawClause = match[0];
    const leadingWhitespace = rawClause.length - rawClause.trimStart().length;
    const trimmedClause = rawClause.trim();
    if (trimmedClause.length > 0) {
      const clauseWordCount = countWords(trimmedClause);
      if (clauseWordCount >= minWordsForRunOn) {
        const startOffset = match.index + leadingWhitespace;
        const endOffset = startOffset + trimmedClause.length;
        spans.push({
          startOffset,
          endOffset,
          quote: transcript.slice(startOffset, endOffset),
          issueType: "run_on_clause",
        });
      }
    }
    match = boundaryRegex.exec(transcript);
  }

  return spans;
}

function classifyPacingBand(
  wordsPerMinute: number,
  minWpm: number,
  maxWpm: number,
): PacingBand {
  if (wordsPerMinute < minWpm) return "too_slow";
  if (wordsPerMinute > maxWpm) return "too_fast";
  return "optimal";
}

function buildOptionalWebhookSignature(
  webhookUrl: string | undefined,
  signingPayload: {
    sessionId: string;
    locale: string;
    wordsPerMinute: number;
    pacingBand: PacingBand;
    intelligibilityScore: number;
    confidenceCalibration: number;
  },
): WebhookSignatureMetadata | undefined {
  if (!webhookUrl) {
    return undefined;
  }
  const secret = process.env.RJ_INTERVIEW_SIGNING_SECRET?.trim();
  if (!secret || Buffer.byteLength(secret) < 32) {
    throw new DomainError("SIGNING_UNAVAILABLE", "Webhook signing is not configured.", 503);
  }

  const signedAt = new Date().toISOString();
  const signatureHex = computeHmacSha256Hex(
    {
      ...signingPayload,
      webhookUrl,
      signedAt,
    },
    secret,
  );

  return {
    algorithm: "hmac-sha256",
    webhookUrl,
    signatureHex,
    signedAt,
  };
}

function buildCoachingRecommendations(params: {
  pacingBand: PacingBand;
  wordsPerMinute: number;
  minWpm: number;
  maxWpm: number;
  fillerWordCount: number;
  pauseRatio: number;
  runOnCount: number;
  hedgingCount: number;
}): string[] {
  const recommendations: string[] = [];

  if (params.pacingBand === "too_fast") {
    recommendations.push(
      `Slow delivery from ${params.wordsPerMinute} WPM toward the ${params.minWpm}-${params.maxWpm} WPM target range to improve articulation.`,
    );
  } else if (params.pacingBand === "too_slow") {
    recommendations.push(
      `Increase speaking tempo from ${params.wordsPerMinute} WPM into the ${params.minWpm}-${params.maxWpm} WPM range to maintain momentum.`,
    );
  } else {
    recommendations.push(
      `Delivery tempo (${params.wordsPerMinute} WPM) is well calibrated within the ${params.minWpm}-${params.maxWpm} WPM target band.`,
    );
  }

  if (params.fillerWordCount >= 3) {
    recommendations.push(
      `Replace ${params.fillerWordCount} detected filler expressions with brief silent pauses between clauses.`,
    );
  }

  if (params.pauseRatio > 0.35) {
    recommendations.push(
      "Reduce extended mid-answer pauses by outlining key STAR transitions before elaborating.",
    );
  }

  if (params.runOnCount > 0) {
    recommendations.push(
      `Break ${params.runOnCount} long run-on clause(s) into concise sentences to improve listener comprehension.`,
    );
  }

  if (params.hedgingCount >= 2) {
    recommendations.push(
      "Replace hedging phrases with direct ownership statements and concrete metrics.",
    );
  }

  return recommendations;
}

export function createMultilingualPacingSupabaseRepository(): CoreStateRepository<AccentPacingPayload> {
  return createAtomicUsageStateRepository<AccentPacingPayload>(
    "rj_interview_core_f04_state_f04",
  );
}

export function analyzeMultilingualPacing(
  input: CreateAccentPacingInput,
  evidence?: PacingEvidence,
): AccentPacingPayload {
  const startedAt = Date.now();
  const profile = resolveLocaleProfile(input.locale);
  const pauseEvents = input.pauseEvents ?? [];
  const countWords = createWordCounter(input.locale);
  const wordCount = countWords(input.transcript);
  const wordsPerMinute = roundTo(wordCount / (input.durationSeconds / 60), 1);
  const pacingBand = classifyPacingBand(
    wordsPerMinute,
    profile.minWpm,
    profile.maxWpm,
  );
  const pauseRatio = computePauseRatio(pauseEvents, input.durationSeconds);

  const fillerSpans = collectPatternSpans(
    input.transcript,
    profile.fillerPatterns,
    "filler_word",
  );
  const hedgingSpans = collectPatternSpans(
    input.transcript,
    profile.hedgingPatterns,
    "hedging_phrase",
  );
  const runOnSpans = collectRunOnClauseSpans(input.transcript, countWords);

  const sourceSpans = [...fillerSpans, ...hedgingSpans, ...runOnSpans].sort(
    (a, b) => a.startOffset - b.startOffset || a.endOffset - b.endOffset,
  );

  const fillerWordCount = fillerSpans.length;
  const safeWordCount = Math.max(1, wordCount);
  const fillerDensity = fillerWordCount / safeWordCount;
  const hedgingDensity = hedgingSpans.length / safeWordCount;

  let pacingPenalty = 0;
  if (wordsPerMinute < profile.minWpm) {
    pacingPenalty = Math.min(28, (profile.minWpm - wordsPerMinute) * 0.45);
  } else if (wordsPerMinute > profile.maxWpm) {
    pacingPenalty = Math.min(32, (wordsPerMinute - profile.maxWpm) * 0.5);
  }

  const fillerPenalty = Math.min(25, fillerDensity * 180);
  const pausePenalty =
    pauseRatio > 0.35
      ? Math.min(20, (pauseRatio - 0.35) * 60)
      : input.durationSeconds >= 45 &&
          pauseEvents.length > 0 &&
          pauseRatio < 0.03
        ? 4
        : 0;
  const runOnPenalty = Math.min(18, runOnSpans.length * 6);

  let intelligibilityScore = roundTo(
    clamp(
      100 - pacingPenalty - fillerPenalty - pausePenalty - runOnPenalty,
      0,
      100,
    ),
    1,
  );

  const lengthConfidenceFactor = wordCount < 20 ? 0.08 : 0;
  const pacingDeviationFactor = pacingBand === "optimal" ? 0 : 0.07;
  let confidenceCalibration = roundTo(
    clamp(
      0.95 -
        hedgingDensity * 1.6 -
        fillerDensity * 0.9 -
        pacingDeviationFactor -
        lengthConfidenceFactor,
      0.1,
      1,
    ),
    4,
  );

  if (evidence) {
    const weight = evidence.confidence * 0.5;
    intelligibilityScore = roundTo(intelligibilityScore * (1 - weight) + evidence.intelligibilityScore * weight, 1);
    confidenceCalibration = roundTo((confidenceCalibration + evidence.confidence) / 2, 4);
    for (const span of evidence.sourceSpans) {
      if (!sourceSpans.some(s => s.startOffset === span.startOffset && s.endOffset === span.endOffset &&
          s.issueType === span.issueType)) sourceSpans.push(span);
    }
    sourceSpans.sort((a, b) => a.startOffset - b.startOffset);
  }

  const webhookSignature = buildOptionalWebhookSignature(input.webhookUrl, {
    sessionId: input.sessionId,
    locale: input.locale,
    wordsPerMinute,
    pacingBand,
    intelligibilityScore,
    confidenceCalibration,
  });

  const coachingRecommendations = buildCoachingRecommendations({
    pacingBand,
    wordsPerMinute,
    minWpm: profile.minWpm,
    maxWpm: profile.maxWpm,
    fillerWordCount,
    pauseRatio,
    runOnCount: runOnSpans.length,
    hedgingCount: hedgingSpans.length,
  });

  const latencyMs = Math.max(0, Date.now() - startedAt);

  return {
    sessionId: input.sessionId,
    locale: input.locale,
    transcript: input.transcript,
    durationSeconds: input.durationSeconds,
    pauseEvents,
    wordCount,
    wordsPerMinute,
    pacingBand,
    fillerWordCount,
    pauseRatio,
    intelligibilityScore,
    confidenceCalibration,
    sourceSpans,
    executionMode: "primary",
    latencyMs,
    localeTargetWpm: {
      min: profile.minWpm,
      max: profile.maxWpm,
    },
    coachingRecommendations,
    ...(input.webhookUrl ? { webhookUrl: input.webhookUrl } : {}),
    ...(webhookSignature ? { webhookSignature } : {}),
  };
}

/**
 * Deterministic <35ms heuristic fallback used when the circuit breaker is open
 * or degraded execution is explicitly simulated.
 */
export function analyzeMultilingualPacingFallback(
  input: CreateAccentPacingInput,
): AccentPacingPayload {
  const startedAt = Date.now();
  const { minWpm, maxWpm } = resolveLocaleProfile(input.locale);
  const pauseEvents = input.pauseEvents ?? [];
  const countWords = createWordCounter(input.locale);
  const wordCount = countWords(input.transcript);
  const wordsPerMinute = roundTo(wordCount / (input.durationSeconds / 60), 1);
  const pacingBand = classifyPacingBand(wordsPerMinute, minWpm, maxWpm);
  const pauseRatio = computePauseRatio(pauseEvents, input.durationSeconds);

  const sourceSpans = collectPatternSpans(
    input.transcript,
    [FALLBACK_FILLER_PATTERN],
    "filler_word",
  );
  const fillerWordCount = sourceSpans.length;
  const fillerDensity = fillerWordCount / Math.max(1, wordCount);

  const pacingPenalty =
    pacingBand === "optimal"
      ? 0
      : pacingBand === "too_slow"
        ? Math.min(25, (minWpm - wordsPerMinute) * 0.4)
        : Math.min(28, (wordsPerMinute - maxWpm) * 0.45);
  const fillerPenalty = Math.min(20, fillerDensity * 150);
  const pausePenalty =
    pauseRatio > 0.35 ? Math.min(18, (pauseRatio - 0.35) * 50) : 0;

  const intelligibilityScore = roundTo(
    clamp(96 - pacingPenalty - fillerPenalty - pausePenalty, 0, 100),
    1,
  );
  const confidenceCalibration = roundTo(
    clamp(0.78 - fillerDensity * 0.8 - (pacingBand === "optimal" ? 0 : 0.08), 0.1, 0.85),
    4,
  );

  const webhookSignature = buildOptionalWebhookSignature(input.webhookUrl, {
    sessionId: input.sessionId,
    locale: input.locale,
    wordsPerMinute,
    pacingBand,
    intelligibilityScore,
    confidenceCalibration,
  });

  const latencyMs = Math.max(0, Date.now() - startedAt);

  return {
    sessionId: input.sessionId,
    locale: input.locale,
    transcript: input.transcript,
    durationSeconds: input.durationSeconds,
    pauseEvents,
    wordCount,
    wordsPerMinute,
    pacingBand,
    fillerWordCount,
    pauseRatio,
    intelligibilityScore,
    confidenceCalibration,
    sourceSpans,
    executionMode: "fallback",
    latencyMs,
    localeTargetWpm: {
      min: minWpm,
      max: maxWpm,
    },
    coachingRecommendations: [
      `Fallback pacing estimate (${wordsPerMinute} WPM, ${pacingBand.replace("_", " ")}). Re-run when primary analyzer recovers for full locale prosody calibration.`,
    ],
    ...(input.webhookUrl ? { webhookUrl: input.webhookUrl } : {}),
    ...(webhookSignature ? { webhookSignature } : {}),
  };
}
