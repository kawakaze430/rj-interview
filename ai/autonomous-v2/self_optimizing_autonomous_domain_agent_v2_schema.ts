import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const AGENT_V2_FEATURE_ID = "R04-F35" as const;
export const AGENT_V2_EVENT_TYPE =
  "com.vitatalent.r04.self_optimizing_autonomous_domain_agent_v2.v1" as const;
export const AGENT_V2_EVENT_SOURCE =
  "/api/v2/rj_interview/self-optimizing-autonomous-domain-agent-v2" as const;
export const AGENT_V2_TABLE_NAME = "rj_interview_autonomous_agent_runs_f35" as const;
export const AGENT_V2_SPIN_UP_SLA_MS = 1500;

export const AgentNodeKindSchema = z.enum(["PLAN", "ACT", "OBSERVE", "REFLECT"]);
export const ExecutionModeSchema = z.enum([
  "BOUNDED_REACT_DAG",
  "SINGLE_STEP_SAFE_FALLBACK",
]);

export const AgentNodeSchema = z.object({
  id: z.string().trim().min(1).max(64),
  kind: AgentNodeKindSchema,
  label: z.string().trim().min(1).max(200),
  dependsOn: z.array(z.string().trim().min(1).max(64)).default([]),
});

export const CreateAutonomousAgentRunSchema = z.object({
  goal: z.string().trim().min(1).max(1000),
  maxSteps: z.number().int().min(1).max(20).default(8),
  nodes: z.array(AgentNodeSchema).min(1).max(50),
  rewardSignal: z.number().min(0).max(1).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateAutonomousAgentRunSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  rewardSignal: z.number().min(0).max(1).optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteAutonomousAgentRunSchema = z.object({
  id: z.string().uuid(),
});

export type AgentNodeKind = z.infer<typeof AgentNodeKindSchema>;
export type ExecutionMode = z.infer<typeof ExecutionModeSchema>;
export type AgentNode = z.output<typeof AgentNodeSchema>;
export type CreateAutonomousAgentRunInput = z.input<typeof CreateAutonomousAgentRunSchema>;
export type CreateAutonomousAgentRunParsed = z.output<typeof CreateAutonomousAgentRunSchema>;

export interface AgentExecutionStep {
  stepIndex: number;
  stepId: string;
  nodeId: string;
  kind: AgentNodeKind;
  label: string;
  dependsOn: string[];
  outcome: "EXECUTED" | "FALLBACK_EXECUTED";
}

export interface AutonomousAgentRunPayload {
  goal: string;
  maxSteps: number;
  nodes: AgentNode[];
  topologicalOrder: string[];
  executedSteps: number;
  executionTrace: AgentExecutionStep[];
  executionMode: ExecutionMode;
  rewardSignal: number | null;
  optimizationScore: number;
  spinUpLatencyMs: number;
  withinSpinUpSla: boolean;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type AutonomousAgentRunRow = CoreStateRow<AutonomousAgentRunPayload>;
