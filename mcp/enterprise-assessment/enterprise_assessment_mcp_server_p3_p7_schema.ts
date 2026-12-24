import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const ENTERPRISE_MCP_SERVER_FEATURE_ID = "R04-F77" as const;
export const ENTERPRISE_MCP_SERVER_EVENT_TYPE =
  "com.vitatalent.r04.enterprise_assessment_mcp_server_p3_p7.v1" as const;
export const ENTERPRISE_MCP_SERVER_EVENT_SOURCE =
  "/api/v2/rj_interview/enterprise-assessment-mcp-server-p3-p7" as const;
export const ENTERPRISE_MCP_SERVER_TABLE_NAME =
  "rj_interview_enterprise_mcp_server_f77" as const;

export const ALLOWED_MCP_SCOPES = [
  "mcp:read",
  "mcp:draft",
  "mcp:audit_export",
] as const;

export const ALLOWED_MCP_TOOLS = [
  "compile_rubric",
  "launch_screen",
  "get_scorecard",
  "export_ll144_audit",
] as const;

export const McpOauthScopeSchema = z.enum(ALLOWED_MCP_SCOPES);
export const AllowedMcpToolSchema = z.enum(ALLOWED_MCP_TOOLS);

export type McpOauthScope = z.infer<typeof McpOauthScopeSchema>;
export type AllowedMcpTool = z.infer<typeof AllowedMcpToolSchema>;
export type McpServerMode = "R22_SCOPED_MCP_ACTIVE" | "READ_ONLY_SAFE_FALLBACK";

export const CreateEnterpriseMcpServerSchema = z.object({
  agentClientId: z.string().trim().min(2).max(128),
  oauthScope: McpOauthScopeSchema,
  toolName: z.string().trim().min(2).max(64),
  toolArguments: z.record(z.string(), z.unknown()),
  humanGateApproved: z.boolean().default(false),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateEnterpriseMcpServerSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  humanGateApproved: z.boolean().optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteEnterpriseMcpServerSchema = z.object({
  id: z.string().uuid(),
});

export type CreateEnterpriseMcpServerInput = z.input<typeof CreateEnterpriseMcpServerSchema>;
export type CreateEnterpriseMcpServerParsed = z.output<typeof CreateEnterpriseMcpServerSchema>;

export interface EnterpriseMcpToolPolicy {
  toolName: AllowedMcpTool;
  requiredScope: McpOauthScope;
  requiresHumanGate: boolean;
}

export interface EnterpriseMcpServerPayload {
  agentClientId: string;
  oauthScope: McpOauthScope;
  requiredScope: McpOauthScope;
  toolName: AllowedMcpTool;
  toolArguments: Record<string, unknown>;
  humanGateApproved: boolean;
  requiresHumanGate: boolean;
  schemaValidated: true;
  scopeVerified: true;
  humanGateEnforced: true;
  autonomousRejectionsBlockedCount: 0;
  r08AuditLogHashSha256: string;
  mcpServerMode: McpServerMode;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type EnterpriseMcpServerRow = CoreStateRow<EnterpriseMcpServerPayload>;
