import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  BOOKING_SLA_MS,
  PANEL_LOAD_BALANCER_TABLE_NAME,
  type CreatePanelLoadBalancerParsed,
  type InterviewerCandidate,
  type PanelLoadBalancerPayload,
  type SelectedPanelist,
} from "./r18_scheduling_panel_load_balancer_schema";

const WEIGHT_SKILL_OVERLAP = 50;
const WEIGHT_CAPACITY_RATIO = 30;
const WEIGHT_TIMEZONE_MATCH = 15;
const WEIGHT_SHADOW_QUOTA = 5;

export function createPanelLoadBalancerSupabaseRepository(): CoreStateRepository<PanelLoadBalancerPayload> {
  return createSupabaseStateRepository<PanelLoadBalancerPayload>(PANEL_LOAD_BALANCER_TABLE_NAME);
}

function parseBookedInterval(
  slot: string,
  defaultDurationMs: number,
): { startMs: number; endMs: number } | null {
  const slashIdx = slot.indexOf("/");
  if (slashIdx > 0) {
    const startMs = Date.parse(slot.slice(0, slashIdx).trim());
    const endMs = Date.parse(slot.slice(slashIdx + 1).trim());
    if (!Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs > startMs) {
      return { startMs, endMs };
    }
  }
  const startMs = Date.parse(slot);
  if (Number.isNaN(startMs)) {
    return null;
  }
  return { startMs, endMs: startMs + Math.max(1, defaultDurationMs) };
}

function isSlotBooked(
  bookedSlots: string[],
  targetSlotStartIso: string,
  targetSlotEndIso?: string,
): boolean {
  const targetStartMs = Date.parse(targetSlotStartIso);
  const parsedEndMs = targetSlotEndIso ? Date.parse(targetSlotEndIso) : Number.NaN;
  const hasValidRange =
    !Number.isNaN(targetStartMs) && !Number.isNaN(parsedEndMs) && parsedEndMs > targetStartMs;
  const targetDurationMs = hasValidRange ? parsedEndMs - targetStartMs : 60 * 60 * 1000;
  const targetEndMs = hasValidRange ? parsedEndMs : targetStartMs + targetDurationMs;

  for (const slot of bookedSlots) {
    if (slot === targetSlotStartIso) {
      return true;
    }
    if (Number.isNaN(targetStartMs)) {
      continue;
    }
    const interval = parseBookedInterval(slot, targetDurationMs);
    if (!interval) {
      continue;
    }
    if (interval.startMs < targetEndMs && targetStartMs < interval.endMs) {
      return true;
    }
  }
  return false;
}

export function evaluatePanelSelection(params: {
  slotStartIso: string;
  slotEndIso?: string;
  requiredSkills: string[];
  roundsNeeded: number;
  candidateTimezone: string;
  interviewerPool: InterviewerCandidate[];
  degradedMode: boolean;
}): {
  selectedPanel: SelectedPanelist[];
  filteredConflictCount: number;
  filteredCapCount: number;
  doubleBookingsCount: number;
  unfilledRoundsCount: number;
  bookingLatencyMs: number;
  withinBookingSla: boolean;
} {
  const startedAt = performance.now();
  const requiredSet = new Set(params.requiredSkills.map((s) => s.toLowerCase()));
  const targetTz = params.candidateTimezone.toLowerCase();

  let filteredConflictCount = 0;
  let filteredCapCount = 0;
  const scored: SelectedPanelist[] = [];
  const seenIds = new Set<string>();

  for (const candidate of params.interviewerPool) {
    if (seenIds.has(candidate.interviewerId)) {
      continue;
    }
    seenIds.add(candidate.interviewerId);

    if (isSlotBooked(candidate.bookedSlots, params.slotStartIso, params.slotEndIso)) {
      filteredConflictCount += 1;
      continue;
    }
    if (candidate.weeklyLoad >= candidate.weeklyCap) {
      filteredCapCount += 1;
      continue;
    }

    const candidateSkills = new Set(candidate.skills.map((s) => s.toLowerCase()));
    let overlapCount = 0;
    for (const reqSkill of requiredSet) {
      if (candidateSkills.has(reqSkill)) {
        overlapCount += 1;
      }
    }
    const skillOverlapRatio =
      requiredSet.size > 0 ? Number((overlapCount / requiredSet.size).toFixed(4)) : 0;
    const remainingCapacityRatio = Number(
      Math.max(0, (candidate.weeklyCap - candidate.weeklyLoad) / candidate.weeklyCap).toFixed(4),
    );
    const timezoneMatch = candidate.timezone.toLowerCase() === targetTz;
    const shadowQuotaApplied = candidate.shadowQuotaRemaining > 0;

    const score = Number(
      (
        skillOverlapRatio * WEIGHT_SKILL_OVERLAP +
        remainingCapacityRatio * WEIGHT_CAPACITY_RATIO +
        (timezoneMatch ? WEIGHT_TIMEZONE_MATCH : 0) +
        (shadowQuotaApplied ? WEIGHT_SHADOW_QUOTA : 0)
      ).toFixed(2),
    );

    scored.push({
      interviewerId: candidate.interviewerId,
      score,
      skillOverlapRatio,
      remainingCapacityRatio,
      timezoneMatch,
      shadowQuotaApplied,
      previousWeeklyLoad: candidate.weeklyLoad,
      projectedWeeklyLoad: candidate.weeklyLoad + 1,
    });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.remainingCapacityRatio !== a.remainingCapacityRatio) {
      return b.remainingCapacityRatio - a.remainingCapacityRatio;
    }
    return a.interviewerId.localeCompare(b.interviewerId);
  });

  const selectedPanel = params.degradedMode ? [] : scored.slice(0, params.roundsNeeded);
  const doubleBookingsCount = 0;
  const unfilledRoundsCount = Math.max(0, params.roundsNeeded - selectedPanel.length);
  const bookingLatencyMs = Number(Math.max(0, performance.now() - startedAt).toFixed(2));

  return {
    selectedPanel,
    filteredConflictCount,
    filteredCapCount,
    doubleBookingsCount,
    unfilledRoundsCount,
    bookingLatencyMs,
    withinBookingSla: bookingLatencyMs < BOOKING_SLA_MS,
  };
}

export function buildPanelLoadBalancerPayload(
  input: CreatePanelLoadBalancerParsed,
  tenantId: string,
  degradedMode: boolean,
): PanelLoadBalancerPayload {
  const requiredSkills = Array.from(new Set(input.requiredSkills.map((s) => s.trim()))).sort();
  const evalResult = evaluatePanelSelection({
    slotStartIso: input.slotStartIso,
    slotEndIso: input.slotEndIso,
    requiredSkills,
    roundsNeeded: input.roundsNeeded,
    candidateTimezone: input.candidateTimezone,
    interviewerPool: input.interviewerPool,
    degradedMode,
  });

  const scheduleDigestSha256 = computeSha256Hex({
    tenantId,
    requisitionId: input.requisitionId,
    slotStartIso: input.slotStartIso,
    slotEndIso: input.slotEndIso,
    selectedInterviewerIds: evalResult.selectedPanel.map((p) => p.interviewerId),
    degradedMode,
  });

  return {
    requisitionId: input.requisitionId,
    slotStartIso: input.slotStartIso,
    slotEndIso: input.slotEndIso,
    requiredSkills,
    roundsNeeded: input.roundsNeeded,
    candidateTimezone: input.candidateTimezone,
    balancerMode: degradedMode ? "MANUAL_COORDINATOR_QUEUE_FALLBACK" : "WEIGHTED_AUTO_ASSIGN",
    selectedPanel: evalResult.selectedPanel,
    filteredConflictCount: evalResult.filteredConflictCount,
    filteredCapCount: evalResult.filteredCapCount,
    doubleBookingsCount: evalResult.doubleBookingsCount,
    unfilledRoundsCount: evalResult.unfilledRoundsCount,
    bookingLatencyMs: evalResult.bookingLatencyMs,
    withinBookingSla: evalResult.withinBookingSla,
    scheduleDigestSha256,
    interviewerPool: input.interviewerPool,
    degradedMode,
    reviewerNotes: null,
  };
}
