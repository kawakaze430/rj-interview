import {
  computeSha256Hex,
} from "../../core/shared/production_kernel";
import {
  POST_CALL_SLA_MS,
  type CreateInterviewerCoachingParsed,
  type DiarizedTurn,
  type FlaggedUtterance,
  type InterviewerCoachingPayload,
} from "./human_interviewer_quality_coaching_analytics_schema";

const LEGAL_RISK_PATTERNS: Array<{ rule: string; regex: RegExp }> = [
  { rule: "marital_or_family_status", regex: /\b(marital status|single or married|expecting a baby|plan to have children|married|spouse|husband|wife|pregnant|children|kids|family plans|childcare|planning a family|have a family|have any children)\b/i },
  { rule: "age_or_graduation_year", regex: /\b(how old are you|what year did you graduate|your age|retirement plans|birth year|year of birth|date of birth|when were you born|what year were you born)\b/i },
  { rule: "religion_or_national_origin", regex: /\b(what religion|church do you attend|where are you originally from|native language|citizenship status|religious|what country are you from|where were you born)\b/i },
  { rule: "disability_or_medical", regex: /\b(medical condition|disability|sick days|mental health|medication|health issues|medical history|physical limitations)\b/i },
];

const LEADING_QUESTION_PATTERNS: Array<{ rule: string; regex: RegExp }> = [
  { rule: "confirmation_bias_tag", regex: /\b(wouldn't you|don't you agree|correct me if i am wrong|isn't that right|wouldn't you agree|don't you think|obviously you used|surely you would|you probably didn't|isn't it true|aren't you|am i right|you would agree|would you agree that|didn't you|surely you)\b/i },
  { rule: "answer_presupposition", regex: /\b(isn't it true that|you agree that .* is best)\b/i },
];

export function auditInterviewerTurns(turns: DiarizedTurn[]): FlaggedUtterance[] {
  const flags: FlaggedUtterance[] = [];
  for (const turn of turns) {
    if (turn.speaker !== "INTERVIEWER") continue;
    for (const pat of LEGAL_RISK_PATTERNS) {
      if (pat.regex.test(turn.utterance.replaceAll("’", "'"))) {
        flags.push({
          turnId: turn.turnId,
          flagType: "LEGAL_RISK_PROTECTED_CLASS",
          matchedRule: pat.rule,
        });
      }
    }
    for (const pat of LEADING_QUESTION_PATTERNS) {
      if (pat.regex.test(turn.utterance.replaceAll("’", "'"))) {
        flags.push({
          turnId: turn.turnId,
          flagType: "LEADING_QUESTION",
          matchedRule: pat.rule,
        });
      }
    }
  }
  return flags;
}

export function buildInterviewerCoachingPayload(
  input: CreateInterviewerCoachingParsed,
  tenantId: string,
  degradedMode: boolean,
  additional: FlaggedUtterance[] = [],
): InterviewerCoachingPayload {
  const startNs = process.hrtime.bigint();
  const interviewerSec = input.turns
    .filter((t) => t.speaker === "INTERVIEWER")
    .reduce((acc, t) => acc + t.durationSec, 0);
  const candidateSec = input.turns
    .filter((t) => t.speaker === "CANDIDATE")
    .reduce((acc, t) => acc + t.durationSec, 0);
  const totalSec = interviewerSec + candidateSec;

  const interviewerTalkPct =
    totalSec > 0 ? Number(((interviewerSec / totalSec) * 100).toFixed(2)) : 0;
  const candidateTalkPct =
    totalSec > 0 ? Number(((candidateSec / totalSec) * 100).toFixed(2)) : 0;

  const coveredDims = new Set(
    input.turns.filter(t => t.speaker === "INTERVIEWER")
      .map((t) => t.rubricDimensionTag?.trim().toLowerCase())
      .filter((d): d is string => Boolean(d)),
  );
  const matchedExpected = input.expectedRubricDimensions.filter((d) =>
    coveredDims.has(d.trim().toLowerCase()),
  ).length;
  const rubricCoveragePct = Number(
    ((matchedExpected / input.expectedRubricDimensions.length) * 100).toFixed(2),
  );

  const flaggedUtterances = degradedMode ? [] : auditInterviewerTurns(input.turns);
  for (const flag of additional) {
    if (!flaggedUtterances.some(f => f.turnId === flag.turnId && f.flagType === flag.flagType))
      flaggedUtterances.push(flag);
  }
  const legalRiskFlagsCount = flaggedUtterances.filter(
    (f) => f.flagType === "LEGAL_RISK_PROTECTED_CLASS",
  ).length;
  const leadingQuestionFlagsCount = flaggedUtterances.filter(
    (f) => f.flagType === "LEADING_QUESTION",
  ).length;

  // Ideal interviewer talk ratio <= 35%; penalize excess talk, leading questions, and legal-risk phrasing.
  const talkPenalty = interviewerTalkPct > 40 ? Math.min(25, (interviewerTalkPct - 40) * 0.6) : 0;
  const qualityRaw =
    rubricCoveragePct * 0.65 +
    35 -
    talkPenalty -
    leadingQuestionFlagsCount * 8 -
    legalRiskFlagsCount * 25;
  const interviewerQualityScorePct = Math.max(0, Math.min(100, Number(qualityRaw.toFixed(2))));

  const coachingDigestSummary =
    legalRiskFlagsCount > 0
      ? `Compliance alert: ${legalRiskFlagsCount} legal-risk prompt(s) flagged; talk ratio ${interviewerTalkPct}%, rubric coverage ${rubricCoveragePct}%.`
      : `Talk ratio ${interviewerTalkPct}% (candidate ${candidateTalkPct}%), rubric coverage ${rubricCoveragePct}%, ${leadingQuestionFlagsCount} leading prompt(s).`;

  const digestChecksumSha256 = computeSha256Hex({
    tenantId,
    interviewerId: input.interviewerId,
    interviewSessionId: input.interviewSessionId,
    interviewerTalkPct,
    rubricCoveragePct,
    flaggedUtterances,
  });

  const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
  const analysisLatencyMs = Math.max(0.01, Number(elapsedMs.toFixed(3)));

  return {
    interviewerId: input.interviewerId,
    interviewSessionId: input.interviewSessionId,
    analyticsMode: degradedMode ? "TALK_RATIO_ONLY_FALLBACK" : "FULL_TRANSCRIPT_AUDITOR",
    privateDigestOnly: input.privateDigestOnly,
    interviewerTalkPct,
    candidateTalkPct,
    rubricCoveragePct,
    legalRiskFlagsCount,
    leadingQuestionFlagsCount,
    flaggedUtterances,
    interviewerQualityScorePct,
    coachingDigestSummary,
    analysisLatencyMs,
    withinPostCallSla: analysisLatencyMs < POST_CALL_SLA_MS,
    digestChecksumSha256,
    degradedMode,
    reviewerNotes: null,
  };
}
