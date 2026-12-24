import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const MCP_ALLOWED_TOOLS = [
  "rubric.score",
  "question.fetch",
  "whiteboard.sync",
  "candidate.export",
  "session.complete",
] as const;

export const MCP_HIGH_RISK_TOOLS = [
  "candidate.export",
  "session.complete",
] as const;

export const MCP_APPROVAL_DECISIONS = ["APPROVED", "REJECTED"] as const;

export const MCP_APPROVAL_STATES = [
  "NOT_REQUIRED",
  "AWAITING_APPROVAL",
  "APPROVED",
  "REJECTED",
] as const;

export const MCP_POLICY_LATENCY_BUDGET_MS = 8;

export const McpToolNameSchema = z.enum(MCP_ALLOWED_TOOLS);
export const McpApprovalDecisionSchema = z.enum(MCP_APPROVAL_DECISIONS);
export const McpApprovalStateSchema = z.enum(MCP_APPROVAL_STATES);

export type McpToolName = z.infer<typeof McpToolNameSchema>;
export type McpApprovalDecision = z.infer<typeof McpApprovalDecisionSchema>;
export type McpApprovalState = z.infer<typeof McpApprovalStateSchema>;
export type McpRiskTier = "STANDARD" | "HIGH_RISK";

export const CreateMcpInvocationSchema = z.object({
  toolName: McpToolNameSchema,
  arguments: z.record(z.string(), z.unknown()),
  capabilityToken: z
    .string()
    .trim()
    .min(16, "Capability token must be at least 16 characters."),
  requireHumanApproval: z.boolean().optional().default(false),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateMcpInvocationSchema = z.object({
  id: z.string().uuid("Invocation id must be a valid UUID."),
  expectedVersion: z
    .number()
    .int("expectedVersion must be an integer.")
    .positive("expectedVersion must be a positive integer."),
  approvalDecision: McpApprovalDecisionSchema.optional(),
  reviewerNotes: z.string().trim().max(2000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteMcpInvocationSchema = z.object({
  id: z.string().uuid("Invocation id must be a valid UUID."),
});

export type CreateMcpInvocationInput = z.input<typeof CreateMcpInvocationSchema>;
export type CreateMcpInvocationParsed = z.output<typeof CreateMcpInvocationSchema>;
export type UpdateMcpInvocationInput = z.infer<typeof UpdateMcpInvocationSchema>;
export type DeleteMcpInvocationInput = z.infer<typeof DeleteMcpInvocationSchema>;

export interface McpToolContractSpec {
  readonly toolName: McpToolName;
  readonly contractVersion: string;
  readonly riskTier: McpRiskTier;
  readonly requiresApprovalByPolicy: boolean;
  readonly maxPayloadBytes: number;
  readonly description: string;
}

export const MCP_TOOL_CONTRACTS: Readonly<Record<McpToolName, McpToolContractSpec>> = {
  "rubric.score": {
    toolName: "rubric.score",
    contractVersion: "1.0.0",
    riskTier: "STANDARD",
    requiresApprovalByPolicy: false,
    maxPayloadBytes: 32_768,
    description: "Scores candidate interview responses against typed rubric dimensions.",
  },
  "question.fetch": {
    toolName: "question.fetch",
    contractVersion: "1.0.0",
    riskTier: "STANDARD",
    requiresApprovalByPolicy: false,
    maxPayloadBytes: 16_384,
    description: "Fetches structured interview questions from the curated question bank.",
  },
  "whiteboard.sync": {
    toolName: "whiteboard.sync",
    contractVersion: "1.0.0",
    riskTier: "STANDARD",
    requiresApprovalByPolicy: false,
    maxPayloadBytes: 32_768,
    description: "Synchronizes structured collaborative whiteboard state snapshots.",
  },
  "candidate.export": {
    toolName: "candidate.export",
    contractVersion: "1.0.0",
    riskTier: "HIGH_RISK",
    requiresApprovalByPolicy: true,
    maxPayloadBytes: 32_768,
    description: "Exports candidate evaluation artifacts (high-risk; requires human approval).",
  },
  "session.complete": {
    toolName: "session.complete",
    contractVersion: "1.0.0",
    riskTier: "HIGH_RISK",
    requiresApprovalByPolicy: true,
    maxPayloadBytes: 32_768,
    description: "Finalizes and seals an interview session (high-risk; requires human approval).",
  },
};

export interface McpPolicyEvaluation {
  allowlistVerified: boolean;
  contractVersion: string;
  riskTier: McpRiskTier;
  requiresHumanApproval: boolean;
  autoApprovalGateTriggered: boolean;
  capabilityTokenSha256: string;
  argumentsSha256: string;
  policyProxyOverheadMs: number;
  policyLatencyBudgetMs: number;
  withinLatencyBudget: boolean;
}

export interface McpExecutionResult {
  toolName: McpToolName;
  mode: "EXECUTED" | "DEGRADED_FALLBACK";
  executedAt: string;
  outputDigestSha256: string;
  summary: string;
  output: Record<string, unknown>;
}

export interface McpApprovalAudit {
  decision: McpApprovalDecision;
  reviewedBy: string;
  reviewedAt: string;
  reviewerNotes?: string;
}

export interface McpInvocationPayload {
  toolName: McpToolName;
  arguments: Record<string, unknown>;
  capabilityTokenSha256: string;
  riskTier: McpRiskTier;
  approvalState: McpApprovalState;
  requireHumanApproval: boolean;
  policy: McpPolicyEvaluation;
  executionResult: McpExecutionResult | null;
  approvalAudit: McpApprovalAudit | null;
  reviewerNotes?: string;
}

export type McpInvocationRow = CoreStateRow<McpInvocationPayload>;
