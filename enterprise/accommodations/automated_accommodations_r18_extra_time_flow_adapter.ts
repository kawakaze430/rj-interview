import {
  computeHmacSha256Hex,
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  ACCOMMODATIONS_TABLE_NAME,
  type AccommodationPayload,
  type CreateAccommodationParsed,
} from "./automated_accommodations_r18_extra_time_flow_schema";

export function createAccommodationSupabaseRepository(): CoreStateRepository<AccommodationPayload> {
  return createSupabaseStateRepository<AccommodationPayload>(ACCOMMODATIONS_TABLE_NAME);
}

export function buildAccommodationPayload(
  input: CreateAccommodationParsed,
  tenantId: string,
  degradedMode: boolean,
): AccommodationPayload {
  const extendedDurationMinutes = Math.round(input.baseDurationMinutes * input.timerMultiplier);

  // Keyed HMAC-SHA256 token digest so short medical terms (e.g., "ADHD") resist rainbow/dictionary attacks.
  const privateTokenDigestSha256 = computeSha256Hex({
    tenantId,
    candidateSessionId: input.candidateSessionId,
    hasPrivateNote: Boolean(input.privateMedicalReasonNote),
    privateNoteHash: input.privateMedicalReasonNote
      ? computeHmacSha256Hex(
          input.privateMedicalReasonNote,
          `${tenantId}:${input.candidateSessionId}`,
        )
      : null,
  });

  const complianceLogDigestSha256 = computeSha256Hex({
    tenantId,
    candidateSessionId: input.candidateSessionId,
    complianceFramework: input.complianceFramework,
    extendedDurationMinutes,
    screenReaderMode: input.screenReaderMode,
    liveCaptionsEnabled: input.liveCaptionsEnabled,
    textOnlyMode: input.textOnlyMode,
  });

  return {
    candidateSessionId: input.candidateSessionId,
    flowMode: degradedMode ? "ROOM_CONFIG_ONLY_FALLBACK" : "R18_AUTO_SLOT_EXTEND",
    baseDurationMinutes: input.baseDurationMinutes,
    timerMultiplier: input.timerMultiplier,
    extendedDurationMinutes,
    screenReaderMode: input.screenReaderMode,
    liveCaptionsEnabled: input.liveCaptionsEnabled,
    textOnlyMode: input.textOnlyMode,
    complianceFramework: input.complianceFramework,
    medicalReasonHiddenFromPanel: true,
    privateTokenDigestSha256,
    complianceLogDigestSha256,
    degradedMode,
    reviewerNotes: null,
  };
}
