import {
  computeHmacSha256Hex,
  DomainError,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  ENTERPRISE_MCP_SERVER_TABLE_NAME,
  type AllowedMcpTool,
  type CreateEnterpriseMcpServerParsed,
  type EnterpriseMcpServerPayload,
  type EnterpriseMcpToolPolicy,
  type McpOauthScope,
} from "./enterprise_assessment_mcp_server_p3_p7_schema";

const DEFAULT_AUDIT_HMAC_SECRET = "r04-f77-r08-audit-log-hmac-key";
const FORBIDDEN_TOOL_PATTERN = /reject|disqualify|auto_decline|terminate/i;

export const MCP_TOOL_POLICIES: Readonly<Record<AllowedMcpTool, EnterpriseMcpToolPolicy>> = {
  compile_rubric: {
    toolName: "compile_rubric",
    requiredScope: "mcp:draft",
    requiresHumanGate: false,
  },
  launch_screen: {
    toolName: "launch_screen",
    requiredScope: "mcp:draft",
    requiresHumanGate: true,
  },
  get_scorecard: {
    toolName: "get_scorecard",
    requiredScope: "mcp:read",
    requiresHumanGate: false,
  },
  export_ll144_audit: {
    toolName: "export_ll144_audit",
    requiredScope: "mcp:audit_export",
    requiresHumanGate: false,
  },
};

export function createEnterpriseMcpServerSupabaseRepository(): CoreStateRepository<EnterpriseMcpServerPayload> {
  return createSupabaseStateRepository<EnterpriseMcpServerPayload>(
    ENTERPRISE_MCP_SERVER_TABLE_NAME,
  );
}

function isAllowedMcpTool(toolName: string): toolName is AllowedMcpTool {
  return Object.prototype.hasOwnProperty.call(MCP_TOOL_POLICIES, toolName);
}

function resolveAuditHmacSecret(): string {
  const configured = process.env.ENTERPRISE_MCP_AUDIT_HMAC_SECRET?.trim();
  return configured && configured.length > 0 ? configured : DEFAULT_AUDIT_HMAC_SECRET;
}

export function isForbiddenRejectionAction(
  toolName: string,
  toolArguments: Record<string, unknown>,
): boolean {
  if (FORBIDDEN_TOOL_PATTERN.test(toolName)) {
    return true;
  }
  const action = toolArguments.action;
  if (typeof action === "string" && action.toLowerCase().includes("reject")) {
    return true;
  }
  return false;
}

export function enforceMcpToolPolicy(input: {
  toolName: string;
  oauthScope: McpOauthScope;
  toolArguments: Record<string, unknown>;
  humanGateApproved: boolean;
}): EnterpriseMcpToolPolicy {
  if (isForbiddenRejectionAction(input.toolName, input.toolArguments)) {
    throw new DomainError(
      "AUTONOMOUS_REJECTION_FORBIDDEN",
      "Autonomous candidate rejection calls are strictly forbidden by R04-F77 policy.",
      403,
      { toolName: input.toolName },
    );
  }

  if (!isAllowedMcpTool(input.toolName)) {
    throw new DomainError(
      "UNKNOWN_MCP_TOOL",
      `Unknown MCP tool '${input.toolName}'.`,
      400,
      { allowedTools: Object.keys(MCP_TOOL_POLICIES) },
    );
  }

  const policy = MCP_TOOL_POLICIES[input.toolName];
  if (input.oauthScope !== policy.requiredScope) {
    throw new DomainError(
      "INSUFFICIENT_MCP_SCOPE",
      `OAuth scope '${input.oauthScope}' does not satisfy required scope '${policy.requiredScope}' for tool '${policy.toolName}'.`,
      403,
      {
        toolName: policy.toolName,
        providedScope: input.oauthScope,
        requiredScope: policy.requiredScope,
      },
    );
  }

  if (policy.requiresHumanGate && !input.humanGateApproved) {
    throw new DomainError(
      "HUMAN_GATE_REQUIRED",
      `Human gate approval is required before executing tool '${policy.toolName}'.`,
      403,
      { toolName: policy.toolName },
    );
  }

  return policy;
}

export function computeR08AuditLogHashSha256(
  value: {
    tenantId: string;
    actorId: string;
    agentClientId: string;
    oauthScope: McpOauthScope;
    toolName: AllowedMcpTool;
    toolArguments: Record<string, unknown>;
    humanGateApproved: boolean;
    degradedMode: boolean;
    reviewerNotes: string | null;
  },
  secret = resolveAuditHmacSecret(),
): string {
  return computeHmacSha256Hex(value, secret);
}

export function buildEnterpriseMcpServerPayload(
  input: CreateEnterpriseMcpServerParsed,
  policy: EnterpriseMcpToolPolicy,
  tenantId: string,
  actorId: string,
  degradedMode: boolean,
): EnterpriseMcpServerPayload {
  const r08AuditLogHashSha256 = computeR08AuditLogHashSha256({
    tenantId,
    actorId,
    agentClientId: input.agentClientId,
    oauthScope: input.oauthScope,
    toolName: policy.toolName,
    toolArguments: input.toolArguments,
    humanGateApproved: input.humanGateApproved,
    degradedMode,
    reviewerNotes: null,
  });

  return {
    agentClientId: input.agentClientId,
    oauthScope: input.oauthScope,
    requiredScope: policy.requiredScope,
    toolName: policy.toolName,
    toolArguments: input.toolArguments,
    humanGateApproved: input.humanGateApproved,
    requiresHumanGate: policy.requiresHumanGate,
    schemaValidated: true,
    scopeVerified: true,
    humanGateEnforced: true,
    autonomousRejectionsBlockedCount: 0,
    r08AuditLogHashSha256,
    mcpServerMode: degradedMode ? "READ_ONLY_SAFE_FALLBACK" : "R22_SCOPED_MCP_ACTIVE",
    degradedMode,
    reviewerNotes: null,
  };
}
