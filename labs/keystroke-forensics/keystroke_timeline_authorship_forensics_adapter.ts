import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  ANOMALOUS_PASTE_LINE_THRESHOLD,
  KEYSTROKE_FORENSICS_TABLE_NAME,
  MAX_COMPACT_LOG_BYTES,
  type CreateKeystrokeForensicsParsed,
  type KeystrokeForensicsPayload,
} from "./keystroke_timeline_authorship_forensics_schema";

export function createKeystrokeForensicsSupabaseRepository(): CoreStateRepository<KeystrokeForensicsPayload> {
  return createSupabaseStateRepository<KeystrokeForensicsPayload>(KEYSTROKE_FORENSICS_TABLE_NAME);
}

export function buildKeystrokeForensicsPayload(
  input: CreateKeystrokeForensicsParsed,
  tenantId: string,
  degradedMode: boolean,
): KeystrokeForensicsPayload {
  let anomalousInstantDumpsCount = 0;
  let debugIterationsCount = 0;
  let totalAddedLines = 0;
  let externalPasteLines = 0;

  for (const ev of input.events) {
    totalAddedLines += ev.linesAdded;
    if (ev.kind === "DEBUG_RUN") {
      debugIterationsCount += 1;
    }
    if (ev.kind === "PASTE" && ev.sourceTag === "EXTERNAL_CLIPBOARD") {
      externalPasteLines += ev.linesAdded;
      if (ev.linesAdded >= ANOMALOUS_PASTE_LINE_THRESHOLD) {
        anomalousInstantDumpsCount += 1;
      }
    }
  }

  const organicLines = Math.max(0, totalAddedLines - externalPasteLines);
  const organicAuthorshipRatioPct =
    totalAddedLines > 0 ? Number(((organicLines / totalAddedLines) * 100).toFixed(2)) : 100;

  const anomalyFlags: string[] = [];
  if (anomalousInstantDumpsCount > 0) {
    anomalyFlags.push("INSTANT_100_LINE_EXTERNAL_DUMP");
  }
  if (input.logPayloadBytes >= MAX_COMPACT_LOG_BYTES) {
    anomalyFlags.push("LOG_SIZE_OVER_500KB_BUDGET");
  }

  const timelineDigestSha256 = computeSha256Hex({
    tenantId,
    candidateSessionId: input.candidateSessionId,
    totalEventsCount: input.events.length,
    anomalousInstantDumpsCount,
    organicAuthorshipRatioPct,
    logPayloadBytes: input.logPayloadBytes,
  });

  return {
    candidateSessionId: input.candidateSessionId,
    playbackMode: degradedMode ? "SUMMARY_ONLY_FALLBACK" : "SCRUBBABLE_OT_TIMELINE_1X_16X",
    sessionDurationSec: input.sessionDurationSec,
    logPayloadBytes: input.logPayloadBytes,
    within500KbLogBudget: input.logPayloadBytes < MAX_COMPACT_LOG_BYTES,
    totalEventsCount: input.events.length,
    anomalousInstantDumpsCount,
    debugIterationsCount,
    organicAuthorshipRatioPct,
    anomalyFlags,
    timelineDigestSha256,
    degradedMode,
    reviewerNotes: null,
  };
}
