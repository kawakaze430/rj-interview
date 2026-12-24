import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const INCIDENT_LAB_FEATURE_ID = "R04-F41" as const;
export const INCIDENT_LAB_EVENT_TYPE =
  "com.vitatalent.r04.multi_repo_incident_response_lab.v1" as const;
export const INCIDENT_LAB_EVENT_SOURCE =
  "/api/v2/rj_interview/multi-repo-incident-response-lab" as const;
export const INCIDENT_LAB_TABLE_NAME = "rj_interview_incident_response_labs_f41" as const;
export const POD_BOOT_SLA_MS = 8000;
export const GRADE_FIX_SLA_MS = 5000;

export const FaultCategorySchema = z.enum([
  "DEADLOCK",
  "MEMORY_LEAK",
  "N_PLUS_ONE_QUERY",
  "BROKEN_RETRY_BACKOFF",
  "TLS_CERT_EXPIRY",
]);

export const ServiceRepoSpecSchema = z.object({
  repoName: z.string().trim().min(1).max(120),
  commitSha: z.string().trim().min(7).max(64),
  seededFault: FaultCategorySchema,
  pytestPassed: z.boolean(),
  rootCauseIdentified: z.boolean(),
});

export const CreateIncidentLabSchema = z.object({
  candidateSessionId: z.string().trim().min(1).max(128),
  scenarioTitle: z.string().trim().min(2).max(200),
  daytonaPodBootMs: z.number().min(0).max(60000).default(3200),
  services: z.array(ServiceRepoSpecSchema).min(1).max(10),
  prPatchSummary: z.string().trim().max(2000).default(""),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateIncidentLabSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  services: z.array(ServiceRepoSpecSchema).min(1).max(10).optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteIncidentLabSchema = z.object({
  id: z.string().uuid(),
});

export type FaultCategory = z.infer<typeof FaultCategorySchema>;
export type ServiceRepoSpec = z.infer<typeof ServiceRepoSpecSchema>;
export type CreateIncidentLabInput = z.input<typeof CreateIncidentLabSchema>;
export type CreateIncidentLabParsed = z.output<typeof CreateIncidentLabSchema>;

export interface IncidentLabPayload {
  candidateSessionId: string;
  scenarioTitle: string;
  labMode: "DAYTONA_K8S_SANDBOX" | "OFFLINE_LOG_REPLAY_FALLBACK";
  daytonaPodBootMs: number;
  gradeLatencyMs: number;
  withinPodBootSla: boolean;
  withinGradeSla: boolean;
  servicesTotal: number;
  testsPassingCount: number;
  rootCausesIdentifiedCount: number;
  debuggingScorePct: number;
  services: ServiceRepoSpec[];
  prPatchDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type IncidentLabRow = CoreStateRow<IncidentLabPayload>;
