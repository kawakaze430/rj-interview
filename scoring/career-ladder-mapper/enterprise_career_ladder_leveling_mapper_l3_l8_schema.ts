import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const CAREER_LADDER_MAPPER_FEATURE_ID = "R04-F58" as const;
export const CAREER_LADDER_MAPPER_EVENT_TYPE =
  "com.vitatalent.r04.enterprise_career_ladder_leveling_mapper_l3_l8.v1" as const;
export const CAREER_LADDER_MAPPER_EVENT_SOURCE =
  "/api/v2/rj_interview/enterprise-career-ladder-leveling-mapper-l3-l8" as const;
export const CAREER_LADDER_MAPPER_TABLE_NAME = "rj_interview_career_ladder_maps_f58" as const;

export const CAREER_TRACKS = ["ENGINEERING", "PRODUCT", "DESIGN", "DATA"] as const;
export const CAREER_LEVELS = ["L3", "L4", "L5", "L6", "L7", "L8"] as const;

export const LEVEL_BAR_THRESHOLDS: Record<CareerLevel, number> = {
  L3: 0,
  L4: 55,
  L5: 67,
  L6: 77,
  L7: 85,
  L8: 93,
};

export const LEVEL_ORDER: Record<CareerLevel, number> = {
  L3: 3,
  L4: 4,
  L5: 5,
  L6: 6,
  L7: 7,
  L8: 8,
};

export const CompetencyEvaluationSchema = z.object({
  competencyKey: z.string().trim().min(1).max(120),
  scorePct: z.number().min(0).max(100),
  weight: z.number().gt(0).max(1000),
});

export const CreateCareerLadderMapSchema = z.object({
  candidateSessionId: z.string().trim().min(1).max(128),
  track: z.enum(CAREER_TRACKS).default("ENGINEERING"),
  targetLevel: z.enum(CAREER_LEVELS),
  competencies: z.array(CompetencyEvaluationSchema).min(1).max(20),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateCareerLadderMapSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteCareerLadderMapSchema = z.object({
  id: z.string().uuid(),
});

export type CareerTrack = (typeof CAREER_TRACKS)[number];
export type CareerLevel = (typeof CAREER_LEVELS)[number];
export type CompetencyEvaluation = z.infer<typeof CompetencyEvaluationSchema>;
export type CreateCareerLadderMapInput = z.input<typeof CreateCareerLadderMapSchema>;
export type CreateCareerLadderMapParsed = z.output<typeof CreateCareerLadderMapSchema>;

export interface CompetencyLevelBarGap {
  competencyKey: string;
  scorePct: number;
  weight: number;
  targetBarPct: number;
  gapPct: number;
  meetsTargetBar: boolean;
}

export interface CareerLadderMapPayload {
  candidateSessionId: string;
  track: CareerTrack;
  targetLevel: CareerLevel;
  recommendedLevel: CareerLevel;
  mapperMode: "WEIGHTED_COMPETENCY_MATRIX" | "RULE_TABLE_FALLBACK";
  compositeScorePct: number;
  levelDeltaFromTarget: number;
  downLevelRisk: boolean;
  competenciesEvaluatedCount: number;
  levelBarGapByCompetency: CompetencyLevelBarGap[];
  matrixDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type CareerLadderMapRow = CoreStateRow<CareerLadderMapPayload>;
