import { performance } from "node:perf_hooks";
import {
  canonicalJson,
  computeSha256Hex,
  DomainError,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  MCP_ALLOWED_TOOLS,
  MCP_HIGH_RISK_TOOLS,
  MCP_POLICY_LATENCY_BUDGET_MS,
  MCP_TOOL_CONTRACTS,
  type McpExecutionResult,
  type McpInvocationPayload,
  type McpPolicyEvaluation,
  type McpToolName,
} from "./typed_mcp_server_tool_schema_contract_schema";

export const MCP_INVOCATIONS_TABLE = "rj_interview_mcp_tool_invocations_f12" as const;

const ALLOWED_TOOL_SET: ReadonlySet<string> = new Set<string>(MCP_ALLOWED_TOOLS);
const HIGH_RISK_TOOL_SET: ReadonlySet<McpToolName> = new Set<McpToolName>(
  MCP_HIGH_RISK_TOOLS,
);
const FORBIDDEN_ARGUMENT_KEYS: ReadonlySet<string> = new Set<string>([
  "__proto__",
  "constructor",
  "prototype",
]);
const MAX_ARGUMENT_KEYS = 64;
const MAX_ARGUMENT_DEPTH = 8;

export function createMcpSupabaseRepository(): CoreStateRepository<McpInvocationPayload> {
  return createSupabaseStateRepository<McpInvocationPayload>(MCP_INVOCATIONS_TABLE);
}

export function isAllowedMcpTool(toolName: string): toolName is McpToolName {
  return ALLOWED_TOOL_SET.has(toolName);
}

export function isHighRiskMcpTool(toolName: McpToolName): boolean {
  return HIGH_RISK_TOOL_SET.has(toolName);
}

export function assertAllowedMcpTool(toolName: string): McpToolName {
  if (!isAllowedMcpTool(toolName)) {
    throw new DomainError(
      "MCP_TOOL_NOT_ALLOWED",
      `MCP tool '${toolName}' is not present in the strict server allowlist.`,
      403,
      { allowedTools: [...MCP_ALLOWED_TOOLS] },
    );
  }
  return toolName;
}

/**
 * Computes a one-way SHA-256 hex digest of a capability token.
 * Raw capability tokens must never be persisted, returned, or emitted in events.
 */
export function digestCapabilityToken(rawCapabilityToken: string): string {
  const normalized = rawCapabilityToken.trim();
  if (normalized.length < 16) {
    throw new DomainError(
      "INVALID_CAPABILITY_TOKEN",
      "Capability token must contain at least 16 non-whitespace characters.",
      400,
    );
  }
  return computeSha256Hex(normalized);
}

function validateArgumentSafety(
  value: unknown,
  depth: number,
  keyCounter: { count: number },
): void {
  if (depth > MAX_ARGUMENT_DEPTH) {
    throw new DomainError(
      "MCP_ARGUMENTS_TOO_DEEP",
      `Tool arguments exceed maximum nesting depth (${MAX_ARGUMENT_DEPTH}).`,
      400,
    );
  }
  if (value === null || typeof value !== "object") {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      validateArgumentSafety(item, depth + 1, keyCounter);
    }
    return;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  keyCounter.count += keys.length;
  if (keyCounter.count > MAX_ARGUMENT_KEYS) {
    throw new DomainError(
      "MCP_ARGUMENTS_TOO_LARGE",
      `Tool arguments exceed maximum allowed property count (${MAX_ARGUMENT_KEYS}).`,
      400,
    );
  }
  for (const key of keys) {
    if (FORBIDDEN_ARGUMENT_KEYS.has(key)) {
      throw new DomainError(
        "MCP_FORBIDDEN_ARGUMENT_KEY",
        `Forbidden argument key detected: '${key}'.`,
        400,
      );
    }
    validateArgumentSafety(record[key], depth + 1, keyCounter);
  }
}

function roundLatencyMs(durationMs: number): number {
  return Math.max(0, Math.round(durationMs * 1000) / 1000);
}

/**
 * Evaluates the strict MCP tool allowlist, argument safety & byte bounds,
 * SHA-256 capability token hashing, high-risk HITL gating, and measures
 * policy proxy overhead against the <8ms budget.
 */
export function evaluateMcpPolicyProxy(input: {
  toolName: string;
  arguments: Record<string, unknown>;
  capabilityToken: string;
  requireHumanApproval: boolean;
}): McpPolicyEvaluation {
  const startedMs = performance.now();

  const verifiedTool = assertAllowedMcpTool(input.toolName);
  const contract = MCP_TOOL_CONTRACTS[verifiedTool];

  validateArgumentSafety(input.arguments, 0, { count: 0 });

  const serializedArgs = canonicalJson(input.arguments);
  const argByteLength = Buffer.byteLength(serializedArgs, "utf8");
  if (argByteLength > contract.maxPayloadBytes) {
    throw new DomainError(
      "MCP_PAYLOAD_TOO_LARGE",
      `Arguments for '${verifiedTool}' exceed contract byte limit (${contract.maxPayloadBytes} bytes).`,
      400,
      { actualBytes: argByteLength, maxBytes: contract.maxPayloadBytes },
    );
  }

  const capabilityTokenSha256 = digestCapabilityToken(input.capabilityToken);
  const argumentsSha256 = computeSha256Hex(serializedArgs);
  const autoApprovalGateTriggered = isHighRiskMcpTool(verifiedTool);
  const requiresHumanApproval =
    autoApprovalGateTriggered || input.requireHumanApproval;

  const policyProxyOverheadMs = roundLatencyMs(performance.now() - startedMs);

  return {
    allowlistVerified: true,
    contractVersion: contract.contractVersion,
    riskTier: contract.riskTier,
    requiresHumanApproval,
    autoApprovalGateTriggered,
    capabilityTokenSha256,
    argumentsSha256,
    policyProxyOverheadMs,
    policyLatencyBudgetMs: MCP_POLICY_LATENCY_BUDGET_MS,
    withinLatencyBudget: policyProxyOverheadMs < MCP_POLICY_LATENCY_BUDGET_MS,
  };
}

/**
 * Executes a verified allowlisted MCP tool handler deterministically.
 */
export function executeMcpToolHandler(input: {
  toolName: McpToolName;
  arguments: Record<string, unknown>;
  tenantId: string;
  actorId: string;
}): McpExecutionResult {
  const executedAt = new Date().toISOString();
  const argumentKeys = Object.keys(input.arguments).sort();
  let output: Record<string, unknown>;
  let summary: string;

  switch (input.toolName) {
    case "rubric.score": {
      output = {
        tool: input.toolName,
        scored: true,
        tenantId: input.tenantId,
        evaluatedFields: argumentKeys,
        rubricContractVersion: MCP_TOOL_CONTRACTS["rubric.score"].contractVersion,
      };
      summary = `Evaluated rubric.score with ${argumentKeys.length} typed argument field(s).`;
      break;
    }
    case "question.fetch": {
      output = {
        tool: input.toolName,
        fetched: true,
        tenantId: input.tenantId,
        filterFields: argumentKeys,
        questionBankVersion: MCP_TOOL_CONTRACTS["question.fetch"].contractVersion,
      };
      summary = `Fetched question.fetch contract payload with ${argumentKeys.length} filter field(s).`;
      break;
    }
    case "whiteboard.sync": {
      output = {
        tool: input.toolName,
        synchronized: true,
        tenantId: input.tenantId,
        syncedFields: argumentKeys,
        snapshotSha256: computeSha256Hex(input.arguments),
      };
      summary = `Synchronized whiteboard.sync snapshot (${argumentKeys.length} field(s)).`;
      break;
    }
    case "candidate.export": {
      output = {
        tool: input.toolName,
        exported: true,
        approvedByPolicyGate: true,
        tenantId: input.tenantId,
        actorId: input.actorId,
        exportManifestSha256: computeSha256Hex(input.arguments),
      };
      summary = "Executed approved high-risk candidate.export operation.";
      break;
    }
    case "session.complete": {
      output = {
        tool: input.toolName,
        completed: true,
        approvedByPolicyGate: true,
        tenantId: input.tenantId,
        actorId: input.actorId,
        completionDigestSha256: computeSha256Hex(input.arguments),
      };
      summary = "Executed approved high-risk session.complete finalization.";
      break;
    }
  }

  return {
    toolName: input.toolName,
    mode: "EXECUTED",
    executedAt,
    outputDigestSha256: computeSha256Hex(output),
    summary,
    output,
  };
}

export function buildDegradedMcpResult(input: {
  toolName: McpToolName;
  tenantId: string;
  reason: string;
}): McpExecutionResult {
  const executedAt = new Date().toISOString();
  const output: Record<string, unknown> = {
    tool: input.toolName,
    degraded: true,
    tenantId: input.tenantId,
    reason: input.reason,
  };
  return {
    toolName: input.toolName,
    mode: "DEGRADED_FALLBACK",
    executedAt,
    outputDigestSha256: computeSha256Hex(output),
    summary: `MCP tool '${input.toolName}' completed in degraded fallback mode: ${input.reason}`,
    output,
  };
}
