import { z } from "zod";

export const CoachStageNodeSchema = z.object({
  id: z.string().trim().min(1).max(64),
  stageType: z.enum([
    "intro",
    "behavioral",
    "technical",
    "system_design",
    "followup",
    "wrap_up",
  ]),
  promptTemplate: z.string().trim().min(4).max(1000),
  dependsOn: z.array(z.string().trim().min(1).max(64)).max(16).default([]),
  timeBudgetSec: z.number().int().min(30).max(3600).default(300),
});

export const CreateMockCoachSchema = z.object({
  candidateName: z.string().trim().min(1).max(120),
  targetRole: z.string().trim().min(2).max(120),
  difficulty: z.enum(["junior", "mid", "senior", "staff"]).default("senior"),
  stages: z.array(CoachStageNodeSchema).min(1).max(32),
  simulateDegraded: z.boolean().optional().default(false),
});

export const UpdateMockCoachSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().min(1),
  currentStageId: z.string().trim().min(1).max(64).optional(),
  candidateTurn: z.string().trim().min(1).max(4000).optional(),
  stages: z.array(CoachStageNodeSchema).min(1).max(32).optional(),
  simulateDegraded: z.boolean().optional().default(false),
});

export const DeleteMockCoachSchema = z.object({
  id: z.string().uuid(),
});

export type CoachStageNode = z.infer<typeof CoachStageNodeSchema>;
export type CreateMockCoachInput = z.infer<typeof CreateMockCoachSchema>;
export type UpdateMockCoachInput = z.infer<typeof UpdateMockCoachSchema>;

export interface CoachCheckpoint {
  stepIndex: number;
  stageId: string;
  coachPrompt: string;
  candidateTurn?: string;
  /** Prompt/stage that the saved response actually answered. */
  answeredStageId?: string;
  answeredPrompt?: string;
  /** Server-bound fingerprint of the versioned update, for exact replay. */
  requestVersion?: number;
  requestFingerprint?: string;
  guidanceScore: number;
  checksum: string;
  recordedAt: string;
}

export interface MockCoachPayload {
  /** Immutable identity of the original create request; older sessions have no fingerprint. */
  createRequestFingerprint?: string;
  candidateName: string;
  targetRole: string;
  difficulty: "junior" | "mid" | "senior" | "staff";
  stages: CoachStageNode[];
  compiledExecutionOrder: string[];
  currentStageId: string;
  completed?: boolean;
  checkpoints: CoachCheckpoint[];
  degradedMode: boolean;
  fallbackReason?: string;
}
