import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const DEVOPS_SANDBOX_FEATURE_ID = "R04-F46" as const;
export const DEVOPS_SANDBOX_EVENT_TYPE =
  "com.vitatalent.r04.devops_k8s_terraform_live_sandbox.v1" as const;
export const DEVOPS_SANDBOX_EVENT_SOURCE =
  "/api/v2/rj_interview/devops-k8s-terraform-live-sandbox" as const;
export const DEVOPS_SANDBOX_TABLE_NAME = "rj_interview_devops_k8s_sandboxes_f46" as const;
export const K3S_READY_SLA_MS = 12000;

export const InfraCheckSchema = z.object({
  checkId: z.string().trim().min(1).max(120),
  category: z.enum(["KUBECTL_FIX", "IAM_LEAST_PRIVILEGE", "TERRAFORM_DRIFT", "OPA_INSPEC"]),
  passed: z.boolean(),
  severity: z.enum(["CRITICAL", "HIGH", "MEDIUM"]).default("HIGH"),
});

export const CreateDevOpsSandboxSchema = z.object({
  candidateSessionId: z.string().trim().min(1).max(128),
  clusterProfile: z.enum(["K3S_SINGLE_NODE", "K3S_MULTI_NAMESPACE", "TERRAFORM_LOCALSTACK"]).default("K3S_SINGLE_NODE"),
  k3sReadyMs: z.number().min(0).max(60000).default(6400),
  networkIsolated: z.boolean().default(true),
  terraformDriftCount: z.number().int().min(0).max(500).default(0),
  checks: z.array(InfraCheckSchema).min(1).max(40),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateDevOpsSandboxSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  checks: z.array(InfraCheckSchema).min(1).max(40).optional(),
  terraformDriftCount: z.number().int().min(0).max(500).optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteDevOpsSandboxSchema = z.object({
  id: z.string().uuid(),
});

export type InfraCheck = z.infer<typeof InfraCheckSchema>;
export type CreateDevOpsSandboxInput = z.input<typeof CreateDevOpsSandboxSchema>;
export type CreateDevOpsSandboxParsed = z.output<typeof CreateDevOpsSandboxSchema>;

export interface DevOpsSandboxPayload {
  candidateSessionId: string;
  clusterProfile: "K3S_SINGLE_NODE" | "K3S_MULTI_NAMESPACE" | "TERRAFORM_LOCALSTACK";
  sandboxMode: "DAYTONA_K3S_ISOLATED" | "STATIC_IAC_PLAN_FALLBACK";
  k3sReadyMs: number;
  withinK3sReadySla: boolean;
  networkIsolated: boolean;
  terraformDriftCount: number;
  checksTotal: number;
  checksPassed: number;
  criticalFailuresCount: number;
  infraScorePct: number;
  checks: InfraCheck[];
  iacStateDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type DevOpsSandboxRow = CoreStateRow<DevOpsSandboxPayload>;
