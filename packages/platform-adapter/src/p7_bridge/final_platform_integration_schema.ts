import { z } from "zod";
import type { CoreStateRow } from "../../../../core/shared/production_kernel";

export const PLATFORM_INTEGRATION_FEATURE_ID = "R04-F40" as const;
export const PLATFORM_INTEGRATION_EVENT_TYPE =
  "com.vitatalent.r04.final_platform_integration_p7_vitatalent_health_.v1" as const;
export const PLATFORM_INTEGRATION_EVENT_SOURCE =
  "/api/v2/rj_interview/final-platform-integration" as const;
export const PLATFORM_INTEGRATION_TABLE_NAME =
  "rj_interview_platform_integration_bindings_f40" as const;
export const HOP_OVERHEAD_SLA_MS = 25;
export const STANDALONE_FALLBACK_SLA_MS = 500;

export const PlatformIdSchema = z.enum(["P7_VITATALENT", "P7_VITAHEALTH_HIPAA"]);

export const ParticipatingRepoSchema = z.enum(["R04", "R06", "R14", "R19", "R39"]);

export const WorkflowTrackSchema = z.enum(["TALENT_TRACK", "HEALTH_TRACK_HIPAA"]);

export const BindingStatusSchema = z.enum(["BOUND_ACTIVE", "STANDALONE_FALLBACK"]);

export const FallbackReasonSchema = z.enum(["OWNxx_PROVIDER_UNAVAILABLE"]).nullable();

export const CreatePlatformIntegrationSchema = z.object({
  platformId: PlatformIdSchema,
  participatingRepos: z
    .array(ParticipatingRepoSchema)
    .min(1)
    .max(5)
    .default(["R04", "R06", "R19"]),
  workflowTrack: WorkflowTrackSchema,
  zedToken: z.string().trim().min(1).max(512).optional(),
  oidcIssuer: z.string().trim().url().max(512),
  simulatePeerOutage: z.boolean().optional(),
  simulateDegraded: z.boolean().optional(),
});

export const UpdatePlatformIntegrationSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  participatingRepos: z.array(ParticipatingRepoSchema).min(1).max(5).optional(),
  workflowTrack: WorkflowTrackSchema.optional(),
  zedToken: z.string().trim().min(1).max(512).optional(),
  oidcIssuer: z.string().trim().url().max(512).optional(),
  simulatePeerOutage: z.boolean().optional(),
  simulateDegraded: z.boolean().optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
});

export const DeletePlatformIntegrationSchema = z.object({
  id: z.string().uuid(),
});

export type PlatformId = z.infer<typeof PlatformIdSchema>;
export type ParticipatingRepo = z.infer<typeof ParticipatingRepoSchema>;
export type WorkflowTrack = z.infer<typeof WorkflowTrackSchema>;
export type BindingStatus = z.infer<typeof BindingStatusSchema>;
export type FallbackReason = z.infer<typeof FallbackReasonSchema>;
export type CreatePlatformIntegrationInput = z.input<typeof CreatePlatformIntegrationSchema>;
export type CreatePlatformIntegrationParsed = z.output<typeof CreatePlatformIntegrationSchema>;

export interface PlatformIntegrationPayload {
  platformId: PlatformId;
  participatingRepos: ParticipatingRepo[];
  workflowTrack: WorkflowTrack;
  zedTokenHash: string | null;
  oidcIssuer: string;
  sdkHopLatencyMs: number;
  withinHopOverheadSla: boolean;
  standaloneFallbackReady: true;
  bindingStatus: BindingStatus;
  fallbackReason: FallbackReason;
  traceId: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type PlatformIntegrationRow = CoreStateRow<PlatformIntegrationPayload>;
