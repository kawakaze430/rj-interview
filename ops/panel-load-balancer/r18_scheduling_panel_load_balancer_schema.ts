import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const PANEL_LOAD_BALANCER_FEATURE_ID = "R04-F43" as const;
export const PANEL_LOAD_BALANCER_EVENT_TYPE =
  "com.vitatalent.r04.r18_scheduling_panel_load_balancer.v1" as const;
export const PANEL_LOAD_BALANCER_EVENT_SOURCE =
  "/api/v2/rj_interview/r18-scheduling-panel-load-balancer" as const;
export const PANEL_LOAD_BALANCER_TABLE_NAME = "rj_interview_panel_load_balancer_f43" as const;
export const BOOKING_SLA_MS = 3000;

export const InterviewerCandidateSchema = z.object({
  interviewerId: z.string().trim().min(1).max(120),
  skills: z.array(z.string().trim().min(1)).max(50),
  timezone: z.string().trim().min(1).max(64).default("UTC"),
  weeklyLoad: z.number().int().min(0).max(100),
  weeklyCap: z.number().int().min(1).max(100),
  shadowQuotaRemaining: z.number().int().min(0).max(50).default(0),
  bookedSlots: z.array(z.string().trim().min(1)).max(200).default([]),
});

export const CreatePanelLoadBalancerSchema = z
  .object({
    requisitionId: z.string().trim().min(1).max(160),
    slotStartIso: z.string().datetime({ offset: true }),
    slotEndIso: z.string().datetime({ offset: true }),
    requiredSkills: z.array(z.string().trim().min(1)).min(1).max(50),
    roundsNeeded: z.number().int().min(1).max(5).default(2),
    candidateTimezone: z.string().trim().min(1).max(64).default("UTC"),
    interviewerPool: z.array(InterviewerCandidateSchema).min(1).max(50),
    simulateDegraded: z.boolean().optional(),
  })
  .refine(
    (val) => new Date(val.slotEndIso).getTime() > new Date(val.slotStartIso).getTime(),
    {
      message: "slotEndIso must be strictly after slotStartIso.",
      path: ["slotEndIso"],
    },
  );

export const UpdatePanelLoadBalancerSchema = z
  .object({
    id: z.string().uuid(),
    expectedVersion: z.number().int().positive(),
    slotStartIso: z.string().datetime({ offset: true }).optional(),
    slotEndIso: z.string().datetime({ offset: true }).optional(),
    requiredSkills: z.array(z.string().trim().min(1)).min(1).max(50).optional(),
    roundsNeeded: z.number().int().min(1).max(5).optional(),
    candidateTimezone: z.string().trim().min(1).max(64).optional(),
    interviewerPool: z.array(InterviewerCandidateSchema).min(1).max(50).optional(),
    reviewerNotes: z.string().trim().max(1000).optional(),
    simulateDegraded: z.boolean().optional(),
  })
  .refine(
    (val) =>
      val.slotStartIso === undefined ||
      val.slotEndIso === undefined ||
      new Date(val.slotEndIso).getTime() > new Date(val.slotStartIso).getTime(),
    {
      message: "slotEndIso must be strictly after slotStartIso.",
      path: ["slotEndIso"],
    },
  );

export const DeletePanelLoadBalancerSchema = z.object({
  id: z.string().uuid(),
});

export type InterviewerCandidate = z.infer<typeof InterviewerCandidateSchema>;
export type CreatePanelLoadBalancerInput = z.input<typeof CreatePanelLoadBalancerSchema>;
export type CreatePanelLoadBalancerParsed = z.output<typeof CreatePanelLoadBalancerSchema>;

export interface SelectedPanelist {
  interviewerId: string;
  score: number;
  skillOverlapRatio: number;
  remainingCapacityRatio: number;
  timezoneMatch: boolean;
  shadowQuotaApplied: boolean;
  previousWeeklyLoad: number;
  projectedWeeklyLoad: number;
}

export type BalancerMode = "WEIGHTED_AUTO_ASSIGN" | "MANUAL_COORDINATOR_QUEUE_FALLBACK";

export interface PanelLoadBalancerPayload {
  requisitionId: string;
  slotStartIso: string;
  slotEndIso: string;
  requiredSkills: string[];
  roundsNeeded: number;
  candidateTimezone: string;
  balancerMode: BalancerMode;
  selectedPanel: SelectedPanelist[];
  filteredConflictCount: number;
  filteredCapCount: number;
  doubleBookingsCount: number;
  unfilledRoundsCount: number;
  bookingLatencyMs: number;
  withinBookingSla: boolean;
  scheduleDigestSha256: string;
  interviewerPool: InterviewerCandidate[];
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type PanelLoadBalancerRow = CoreStateRow<PanelLoadBalancerPayload>;
