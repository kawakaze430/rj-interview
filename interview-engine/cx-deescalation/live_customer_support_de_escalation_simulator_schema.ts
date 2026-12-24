import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const CX_DEESCALATION_SIM_FEATURE_ID = "R04-F69" as const;
export const CX_DEESCALATION_SIM_EVENT_TYPE =
  "com.vitatalent.r04.live_customer_support_de_escalation_simulator.v1" as const;
export const CX_DEESCALATION_SIM_EVENT_SOURCE =
  "/api/v2/rj_interview/live-customer-support-de-escalation-simulator" as const;
export const CX_DEESCALATION_SIM_TABLE_NAME = "rj_interview_cx_deescalation_sims_f69" as const;
export const CX_DEESCALATION_SCORING_SLA_MS = 10000;

export const PersonaSeveritySchema = z.enum([
  "FRUSTRATED",
  "ESCALATED_CHURN_RISK",
  "EXECUTIVE_OUTAGE",
]);

export const TicketChannelSchema = z.enum(["EMAIL", "CHAT", "VOICE"]);

export const TicketHandledSchema = z.object({
  ticketId: z.string().trim().min(1).max(120),
  channel: TicketChannelSchema,
  empathyScore: z.number().min(0).max(100),
  policyAdherenceScore: z.number().min(0).max(100),
  resolutionAccuracyScore: z.number().min(0).max(100),
  deEscalated: z.boolean(),
});

export const CreateCxDeescalationSimSchema = z.object({
  candidateSessionId: z.string().trim().min(1).max(128),
  personaSeverity: PersonaSeveritySchema,
  ticketsHandled: z.array(TicketHandledSchema).min(1).max(20),
  scoringLatencyMs: z.number().finite().min(0).default(2100),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateCxDeescalationSimSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteCxDeescalationSimSchema = z.object({
  id: z.string().uuid(),
});

export type PersonaSeverity = z.infer<typeof PersonaSeveritySchema>;
export type TicketChannel = z.infer<typeof TicketChannelSchema>;
export type TicketHandled = z.infer<typeof TicketHandledSchema>;
export type CreateCxDeescalationSimInput = z.input<typeof CreateCxDeescalationSimSchema>;
export type CreateCxDeescalationSimParsed = z.output<typeof CreateCxDeescalationSimSchema>;

export interface CxDeescalationSimPayload {
  candidateSessionId: string;
  personaSeverity: PersonaSeverity;
  simMode: "OMNICHANNEL_LIVE_SIM" | "TEXT_INBOX_ONLY_FALLBACK";
  ticketsCount: number;
  averageEmpathyPct: number;
  averagePolicyAdherencePct: number;
  averageResolutionAccuracyPct: number;
  deEscalationRatePct: number;
  predictedCsatScore: number;
  scoringLatencyMs: number;
  withinScoringSla: boolean;
  simulationDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type CxDeescalationSimRow = CoreStateRow<CxDeescalationSimPayload>;
