import {
  computeSha256Hex,
  DomainError,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  AGENT_V2_SPIN_UP_SLA_MS,
  AGENT_V2_TABLE_NAME,
  type AgentExecutionStep,
  type AgentNode,
  type AutonomousAgentRunPayload,
  type CreateAutonomousAgentRunParsed,
  type ExecutionMode,
} from "./self_optimizing_autonomous_domain_agent_v2_schema";

export function createAutonomousAgentSupabaseRepository(): CoreStateRepository<AutonomousAgentRunPayload> {
  return createSupabaseStateRepository<AutonomousAgentRunPayload>(AGENT_V2_TABLE_NAME);
}

/**
 * Validates that the provided nodes form a Directed Acyclic Graph (DAG) using
 * Kahn's topological sort algorithm. Throws DomainError("DAG_CYCLE_DETECTED")
 * when a cycle is present.
 */
export function topologicalSortNodes(nodes: AgentNode[]): string[] {
  const nodeIds = new Set<string>();
  for (const node of nodes) {
    if (nodeIds.has(node.id)) {
      throw new DomainError(
        "DUPLICATE_NODE_ID",
        `Duplicate node ID '${node.id}' in state graph.`,
        400,
        { nodeId: node.id },
      );
    }
    nodeIds.add(node.id);
  }

  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();

  for (const node of nodes) {
    inDegree.set(node.id, 0);
    adjacency.set(node.id, []);
  }

  for (const node of nodes) {
    const uniqueDeps = new Set(node.dependsOn);
    for (const depId of uniqueDeps) {
      if (!nodeIds.has(depId)) {
        throw new DomainError(
          "UNKNOWN_NODE_DEPENDENCY",
          `Node '${node.id}' depends on unknown node '${depId}'.`,
          400,
          { nodeId: node.id, dependencyId: depId },
        );
      }
      adjacency.get(depId)?.push(node.id);
      inDegree.set(node.id, (inDegree.get(node.id) ?? 0) + 1);
    }
  }

  const queue: string[] = [];
  for (const node of nodes) {
    if ((inDegree.get(node.id) ?? 0) === 0) {
      queue.push(node.id);
    }
  }

  const order: string[] = [];
  let head = 0;
  while (head < queue.length) {
    const currentId = queue[head];
    head += 1;
    order.push(currentId);

    const neighbors = adjacency.get(currentId) ?? [];
    for (const nextId of neighbors) {
      const nextDegree = (inDegree.get(nextId) ?? 0) - 1;
      inDegree.set(nextId, nextDegree);
      if (nextDegree === 0) {
        queue.push(nextId);
      }
    }
  }

  if (order.length !== nodes.length) {
    const cycleNodeIds = nodes
      .filter((node) => (inDegree.get(node.id) ?? 0) > 0)
      .map((node) => node.id);

    throw new DomainError(
      "DAG_CYCLE_DETECTED",
      "State graph contains a dependency cycle and cannot be topologically ordered.",
      400,
      { cycleNodeIds },
    );
  }

  return order;
}

export function computeOptimizationScore(params: {
  totalNodes: number;
  executedSteps: number;
  nodes: AgentNode[];
  rewardSignal: number | null;
  degradedMode: boolean;
}): number {
  const { totalNodes, executedSteps, nodes, rewardSignal, degradedMode } = params;
  const completionRatio = totalNodes > 0 ? executedSteps / totalNodes : 0;
  const distinctKinds = new Set(nodes.map((node) => node.kind)).size;
  const kindCoverage = distinctKinds / 4;
  const normalizedReward = rewardSignal ?? 0.5;
  const rawScore = 0.45 * completionRatio + 0.35 * normalizedReward + 0.2 * kindCoverage;
  const adjusted = degradedMode ? Math.min(rawScore, 0.35) : rawScore;
  return Number(Math.max(0, Math.min(1, adjusted)).toFixed(4));
}

export function buildExecutionTrace(params: {
  tenantId: string;
  goal: string;
  nodes: AgentNode[];
  topologicalOrder: string[];
  executedSteps: number;
  degradedMode: boolean;
}): AgentExecutionStep[] {
  const nodeMap = new Map<string, AgentNode>(params.nodes.map((node) => [node.id, node]));
  const trace: AgentExecutionStep[] = [];

  for (let i = 0; i < params.executedSteps; i += 1) {
    const nodeId = params.topologicalOrder[i];
    const node = nodeMap.get(nodeId);
    if (!node) continue;
    const stepId = `step_${computeSha256Hex({
      tenantId: params.tenantId,
      goal: params.goal,
      nodeId,
      stepIndex: i,
    }).slice(0, 12)}`;
    trace.push({
      stepIndex: i,
      stepId,
      nodeId: node.id,
      kind: node.kind,
      label: node.label,
      dependsOn: node.dependsOn,
      outcome: params.degradedMode ? "FALLBACK_EXECUTED" : "EXECUTED",
    });
  }

  return trace;
}

export function buildAutonomousAgentRunPayload(
  input: CreateAutonomousAgentRunParsed,
  tenantId: string,
  degradedMode: boolean,
): AutonomousAgentRunPayload {
  const startedAt = performance.now();
  const topologicalOrder = topologicalSortNodes(input.nodes);

  const executionMode: ExecutionMode = degradedMode
    ? "SINGLE_STEP_SAFE_FALLBACK"
    : "BOUNDED_REACT_DAG";
  const executedSteps = degradedMode
    ? Math.min(1, topologicalOrder.length)
    : Math.min(input.nodes.length, input.maxSteps);

  const executionTrace = buildExecutionTrace({
    tenantId,
    goal: input.goal,
    nodes: input.nodes,
    topologicalOrder,
    executedSteps,
    degradedMode,
  });

  const rewardSignal = input.rewardSignal ?? null;
  const optimizationScore = computeOptimizationScore({
    totalNodes: input.nodes.length,
    executedSteps,
    nodes: input.nodes,
    rewardSignal,
    degradedMode,
  });

  const spinUpLatencyMs = Number((performance.now() - startedAt).toFixed(3));

  return {
    goal: input.goal,
    maxSteps: input.maxSteps,
    nodes: input.nodes,
    topologicalOrder,
    executedSteps,
    executionTrace,
    executionMode,
    rewardSignal,
    optimizationScore,
    spinUpLatencyMs,
    withinSpinUpSla: spinUpLatencyMs < AGENT_V2_SPIN_UP_SLA_MS,
    degradedMode,
    reviewerNotes: null,
  };
}
