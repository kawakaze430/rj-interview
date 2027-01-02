import type { CoreStateRepository } from "../shared/production_kernel";
import { computeSha256Hex, DomainError } from "../shared/production_kernel";
import { createAtomicUsageStateRepository } from "../shared/supabase_state_repository";
import type {
  ApplyWhiteboardDeltaInput,
  CreateWhiteboardSessionInput,
  WhiteboardCausalOrder,
  WhiteboardDeltaResult,
  WhiteboardEdge,
  WhiteboardNode,
  WhiteboardOperation,
  WhiteboardOperationLogEntry,
  WhiteboardStatePayload,
  WhiteboardTombstone,
} from "./coding_whiteboard_system_design_sim_schema";

const MAX_UNCOMPACTED_LOG_ENTRIES = 200;
const MAX_UNCOMPACTED_TOMBSTONES = 100;

export function createCodingWhiteboardSupabaseRepository(): CoreStateRepository<WhiteboardStatePayload> {
  return createAtomicUsageStateRepository<WhiteboardStatePayload>(
    "rj_interview_core_f03_state_f03",
  );
}

function compareStringsLex(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareClockPair(
  aLamport: number,
  aClientId: string,
  bLamport: number,
  bClientId: string,
): number {
  if (aLamport !== bLamport) {
    return aLamport - bLamport;
  }
  return compareStringsLex(aClientId, bClientId);
}

function canonicalizeVectorClock(
  clock: Record<string, number>,
): Record<string, number> {
  const sortedKeys = Object.keys(clock).sort(compareStringsLex);
  const result: Record<string, number> = {};
  for (const key of sortedKeys) {
    const value = clock[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      result[key] = Math.floor(value);
    }
  }
  return result;
}

function canonicalizeNodes(nodes: Iterable<WhiteboardNode>): WhiteboardNode[] {
  const deduped = new Map<string, WhiteboardNode>();
  for (const node of nodes) {
    deduped.set(node.id, {
      id: node.id,
      label: node.label,
      kind: node.kind,
      x: node.x,
      y: node.y,
    });
  }
  return Array.from(deduped.values()).sort((a, b) =>
    compareStringsLex(a.id, b.id),
  );
}

function edgeKey(edge: WhiteboardEdge): string {
  return `${edge.from}\u0000${edge.to}\u0000${edge.label ?? ""}`;
}

function canonicalizeEdges(edges: Iterable<WhiteboardEdge>): WhiteboardEdge[] {
  const deduped = new Map<string, WhiteboardEdge>();
  for (const edge of edges) {
    const normalized: WhiteboardEdge =
      edge.label !== undefined && edge.label.length > 0
        ? { from: edge.from, to: edge.to, label: edge.label }
        : { from: edge.from, to: edge.to };
    deduped.set(edgeKey(normalized), normalized);
  }
  return Array.from(deduped.values()).sort((a, b) => {
    const fromCmp = compareStringsLex(a.from, b.from);
    if (fromCmp !== 0) return fromCmp;
    const toCmp = compareStringsLex(a.to, b.to);
    if (toCmp !== 0) return toCmp;
    return compareStringsLex(a.label ?? "", b.label ?? "");
  });
}

function compareVectorClocks(
  current: Record<string, number>,
  incoming: Record<string, number>,
): WhiteboardCausalOrder {
  const keys = new Set<string>([
    ...Object.keys(current),
    ...Object.keys(incoming),
  ]);
  let incomingGreater = false;
  let currentGreater = false;

  for (const key of keys) {
    const cVal = current[key] ?? 0;
    const iVal = incoming[key] ?? 0;
    if (iVal > cVal) incomingGreater = true;
    if (cVal > iVal) currentGreater = true;
  }

  if (incomingGreater && currentGreater) {
    return "CONCURRENT_MERGED";
  }
  if (currentGreater && !incomingGreater) {
    return "STALE_RECONCILED";
  }
  return "CAUSAL_ADVANCE";
}

function mergeVectorClocks(
  current: Record<string, number>,
  incoming: Record<string, number>,
  clientId: string,
): Record<string, number> {
  const merged: Record<string, number> = {};
  const keys = new Set<string>([
    ...Object.keys(current),
    ...Object.keys(incoming),
    clientId,
  ]);
  for (const key of keys) {
    merged[key] = Math.max(current[key] ?? 0, incoming[key] ?? 0);
  }
  merged[clientId] = Math.max(
    merged[clientId] ?? 0,
    (current[clientId] ?? 0) + 1,
  );
  return canonicalizeVectorClock(merged);
}

export function computeWhiteboardSnapshotChecksum(
  state: Pick<
    WhiteboardStatePayload,
    | "sessionTitle"
    | "language"
    | "codeSnapshot"
    | "nodes"
    | "edges"
    | "lamportClock"
    | "vectorClock"
  >,
): string {
  return computeSha256Hex({
    sessionTitle: state.sessionTitle,
    language: state.language,
    codeSnapshot: state.codeSnapshot,
    nodes: canonicalizeNodes(state.nodes),
    edges: canonicalizeEdges(state.edges),
    lamportClock: state.lamportClock,
    vectorClock: canonicalizeVectorClock(state.vectorClock),
  });
}

function validateGraph(nodes: WhiteboardNode[], edges: WhiteboardEdge[]): void {
  const ids = new Set(nodes.map((node) => node.id));
  if (ids.size !== nodes.length || nodes.length > 500 || edges.length > 1000 ||
      new Set(edges.map(edgeKey)).size !== edges.length ||
      edges.some((edge) => !ids.has(edge.from) || !ids.has(edge.to))) {
    throw new DomainError("INVALID_GRAPH", "Use unique nodes and edges with existing endpoints within the board limits.", 400);
  }
}

export function buildInitialWhiteboardState(
  input: CreateWhiteboardSessionInput,
  nowIso = new Date().toISOString(),
): WhiteboardStatePayload {
  validateGraph(input.nodes, input.edges);
  const initialClock = canonicalizeVectorClock({
    ...(input.vectorClock ?? {}),
    [input.clientId]: Math.max(1, input.vectorClock?.[input.clientId] ?? 1),
  });
  const maxClockVal = Object.values(initialClock).reduce(
    (max, val) => (val > max ? val : max),
    1,
  );
  const nodes = canonicalizeNodes(input.nodes);
  const edges = canonicalizeEdges(input.edges);

  const baseState: Omit<WhiteboardStatePayload, "snapshotChecksum"> = {
    sessionTitle: input.sessionTitle,
    language: input.language,
    codeSnapshot: input.codeSnapshot,
    nodes,
    edges,
    lamportClock: maxClockVal,
    vectorClock: initialClock,
    tombstones: {},
    operationLog: [],
    compactionCount: 0,
    lastClientId: input.clientId,
    degradedFallbackUsed: Boolean(input.simulateDegraded),
    lastAppliedAt: nowIso,
  };

  return {
    ...baseState,
    snapshotChecksum: computeWhiteboardSnapshotChecksum(baseState),
  };
}

function readFiniteNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function readNonEmptyString(value: unknown, fallback: string): string {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return fallback;
}

function applyCodePatch(
  currentCode: string,
  data: Record<string, unknown> | undefined,
): string {
  if (!data) return currentCode;

  if (typeof data.codeSnapshot === "string") {
    return data.codeSnapshot.slice(0, 200_000);
  }
  if (typeof data.content === "string") {
    return data.content.slice(0, 200_000);
  }
  if (typeof data.append === "string") {
    return `${currentCode}${data.append}`.slice(0, 200_000);
  }
  if (
    typeof data.search === "string" &&
    data.search.length > 0 &&
    typeof data.replacement === "string"
  ) {
    return currentCode.replace(data.search, data.replacement).slice(0, 200_000);
  }
  if (
    typeof data.startLine === "number" &&
    typeof data.endLine === "number" &&
    typeof data.text === "string"
  ) {
    const lines = currentCode.split("\n");
    const start = Math.max(0, Math.min(lines.length, Math.floor(data.startLine)));
    const end = Math.max(start, Math.min(lines.length, Math.floor(data.endLine)));
    const replacementLines = data.text.split("\n");
    lines.splice(start, end - start, ...replacementLines);
    return lines.join("\n").slice(0, 200_000);
  }
  return currentCode;
}

function sortOperationsDeterministically(
  operations: readonly WhiteboardOperation[],
): WhiteboardOperation[] {
  return operations
    .map((operation, index) => ({ operation, index }))
    .sort((a, b) => {
      const targetCmp = compareStringsLex(
        a.operation.targetId,
        b.operation.targetId,
      );
      if (targetCmp !== 0) return targetCmp;
      return a.index - b.index;
    })
    .map((entry) => entry.operation);
}

/**
 * Conflict-free delta reconciliation with Lamport + vector-clock causal ordering,
 * deterministic tie-breaking by (lamportClock, clientId, targetId),
 * deterministic snapshot compaction, and SHA-256 snapshot checksum.
 */
export function reconcileWhiteboardDeltas(
  current: WhiteboardStatePayload,
  delta: ApplyWhiteboardDeltaInput,
  nowIso = new Date().toISOString(),
): WhiteboardDeltaResult {
  const causalOrder = compareVectorClocks(
    current.vectorClock,
    delta.vectorClock,
  );
  const mergedVectorClock = mergeVectorClocks(
    current.vectorClock,
    delta.vectorClock,
    delta.clientId,
  );
  const mergedLamportClock =
    Math.max(current.lamportClock, delta.lamportClock) + 1;

  const nodeMap = new Map<string, WhiteboardNode>();
  for (const node of current.nodes) {
    nodeMap.set(node.id, { ...node });
  }

  const edgeMap = new Map<string, WhiteboardEdge>();
  for (const edge of current.edges) {
    edgeMap.set(edgeKey(edge), { ...edge });
  }

  const tombstones: Record<string, WhiteboardTombstone> = {
    ...current.tombstones,
  };
  let codeSnapshot = current.codeSnapshot;
  let appliedOperations = 0;
  let skippedOperations = 0;

  const newLogEntries: WhiteboardOperationLogEntry[] = [];
  const orderedOps = sortOperationsDeterministically(delta.operations);

  for (const operation of orderedOps) {
    const existingTombstone = tombstones[operation.targetId];

    if (operation.op === "upsert_node") {
      if (
        existingTombstone &&
        compareClockPair(
          delta.lamportClock,
          delta.clientId,
          existingTombstone.lamportClock,
          existingTombstone.clientId,
        ) <= 0
      ) {
        skippedOperations += 1;
        continue;
      }

      const prev = nodeMap.get(operation.targetId);
      const data = operation.data ?? {};
      const nextNode: WhiteboardNode = {
        id: operation.targetId,
        label: readNonEmptyString(data.label, prev?.label ?? operation.targetId),
        kind: readNonEmptyString(data.kind, prev?.kind ?? "service"),
        x: readFiniteNumber(data.x, prev?.x ?? 0),
        y: readFiniteNumber(data.y, prev?.y ?? 0),
      };
      nodeMap.set(nextNode.id, nextNode);
      if (existingTombstone) {
        delete tombstones[operation.targetId];
      }
      appliedOperations += 1;
      newLogEntries.push({
        op: operation.op,
        targetId: operation.targetId,
        clientId: delta.clientId,
        lamportClock: delta.lamportClock,
        appliedAt: nowIso,
      });
    } else if (operation.op === "remove_node") {
      if (
        existingTombstone &&
        compareClockPair(
          delta.lamportClock,
          delta.clientId,
          existingTombstone.lamportClock,
          existingTombstone.clientId,
        ) < 0
      ) {
        skippedOperations += 1;
        continue;
      }

      nodeMap.delete(operation.targetId);
      for (const [key, edge] of Array.from(edgeMap.entries())) {
        if (edge.from === operation.targetId || edge.to === operation.targetId) {
          edgeMap.delete(key);
        }
      }
      tombstones[operation.targetId] = {
        targetId: operation.targetId,
        lamportClock: delta.lamportClock,
        clientId: delta.clientId,
        removedAt: nowIso,
      };
      appliedOperations += 1;
      newLogEntries.push({
        op: operation.op,
        targetId: operation.targetId,
        clientId: delta.clientId,
        lamportClock: delta.lamportClock,
        appliedAt: nowIso,
      });
    } else if (operation.op === "upsert_edge") {
      const data = operation.data ?? {};
      const from = readNonEmptyString(data.from, "");
      const to = readNonEmptyString(data.to, "");
      if (!from || !to) {
        skippedOperations += 1;
        continue;
      }
      const label =
        typeof data.label === "string" && data.label.trim().length > 0
          ? data.label.trim()
          : undefined;
      const edge: WhiteboardEdge = label ? { from, to, label } : { from, to };
      edgeMap.set(edgeKey(edge), edge);
      appliedOperations += 1;
      newLogEntries.push({
        op: operation.op,
        targetId: operation.targetId,
        clientId: delta.clientId,
        lamportClock: delta.lamportClock,
        appliedAt: nowIso,
      });
    } else if (operation.op === "patch_code") {
      const isStaleCodePatch =
        causalOrder === "STALE_RECONCILED" &&
        compareClockPair(
          delta.lamportClock,
          delta.clientId,
          current.lamportClock,
          current.lastClientId,
        ) < 0;

      if (isStaleCodePatch) {
        skippedOperations += 1;
        continue;
      }

      codeSnapshot = applyCodePatch(codeSnapshot, operation.data);
      appliedOperations += 1;
      newLogEntries.push({
        op: operation.op,
        targetId: operation.targetId,
        clientId: delta.clientId,
        lamportClock: delta.lamportClock,
        appliedAt: nowIso,
      });
    }
  }

  let operationLog: WhiteboardOperationLogEntry[] = [
    ...current.operationLog,
    ...newLogEntries,
  ];
  let prunedTombstones = 0;
  let compacted = false;
  let compactionCount = current.compactionCount;

  const shouldCompact =
    delta.compactSnapshot === true ||
    operationLog.length > MAX_UNCOMPACTED_LOG_ENTRIES ||
    Object.keys(tombstones).length > MAX_UNCOMPACTED_TOMBSTONES;

  if (shouldCompact) {
    const tombstonedIds = new Set<string>(Object.keys(tombstones));
    operationLog = operationLog
      .filter((entry) => !tombstonedIds.has(entry.targetId))
      .slice(-50);

    for (const id of Array.from(tombstonedIds)) {
      if (!nodeMap.has(id)) {
        delete tombstones[id];
        prunedTombstones += 1;
      }
    }
    compacted = true;
    compactionCount += 1;
  }

  const canonicalNodes = canonicalizeNodes(nodeMap.values());
  const canonicalEdges = canonicalizeEdges(edgeMap.values());
  validateGraph(canonicalNodes, canonicalEdges);

  const nextStateBase: Omit<WhiteboardStatePayload, "snapshotChecksum"> = {
    sessionTitle: current.sessionTitle,
    language: current.language,
    codeSnapshot,
    nodes: canonicalNodes,
    edges: canonicalEdges,
    lamportClock: mergedLamportClock,
    vectorClock: mergedVectorClock,
    tombstones,
    operationLog,
    compactionCount,
    lastClientId: delta.clientId,
    degradedFallbackUsed: false,
    lastAppliedAt: nowIso,
  };

  const snapshotChecksum = computeWhiteboardSnapshotChecksum(nextStateBase);
  const nextState: WhiteboardStatePayload = {
    ...nextStateBase,
    snapshotChecksum,
  };

  return {
    nextState,
    appliedOperations,
    skippedOperations,
    prunedTombstones,
    compacted,
    snapshotChecksum,
    degradedFallbackUsed: false,
    causalOrder,
  };
}

/**
 * Fast deterministic fallback (<500ms) used when tenant circuit breaker is open
 * or degraded mode is triggered. Applies operations in bounded O(n) pass with
 * automatic compaction and valid SHA-256 snapshot checksum.
 */
export function reconcileWhiteboardFallback(
  current: WhiteboardStatePayload,
  delta: ApplyWhiteboardDeltaInput,
  nowIso = new Date().toISOString(),
): WhiteboardDeltaResult {
  const mergedVectorClock = mergeVectorClocks(
    current.vectorClock,
    delta.vectorClock,
    delta.clientId,
  );
  const mergedLamportClock =
    Math.max(current.lamportClock, delta.lamportClock) + 1;

  const nodeMap = new Map<string, WhiteboardNode>();
  for (const node of current.nodes) {
    nodeMap.set(node.id, { ...node });
  }

  const edgeMap = new Map<string, WhiteboardEdge>();
  for (const edge of current.edges) {
    edgeMap.set(edgeKey(edge), { ...edge });
  }

  let codeSnapshot = current.codeSnapshot;
  let appliedOperations = 0;
  let skippedOperations = 0;

  for (const operation of sortOperationsDeterministically(delta.operations)) {
    if (operation.op === "upsert_node") {
      const prev = nodeMap.get(operation.targetId);
      const data = operation.data ?? {};
      nodeMap.set(operation.targetId, {
        id: operation.targetId,
        label: readNonEmptyString(data.label, prev?.label ?? operation.targetId),
        kind: readNonEmptyString(data.kind, prev?.kind ?? "service"),
        x: readFiniteNumber(data.x, prev?.x ?? 0),
        y: readFiniteNumber(data.y, prev?.y ?? 0),
      });
      appliedOperations += 1;
    } else if (operation.op === "remove_node") {
      nodeMap.delete(operation.targetId);
      for (const [key, edge] of Array.from(edgeMap.entries())) {
        if (edge.from === operation.targetId || edge.to === operation.targetId) {
          edgeMap.delete(key);
        }
      }
      appliedOperations += 1;
    } else if (operation.op === "upsert_edge") {
      const data = operation.data ?? {};
      const from = readNonEmptyString(data.from, "");
      const to = readNonEmptyString(data.to, "");
      if (!from || !to) {
        skippedOperations += 1;
        continue;
      }
      const label =
        typeof data.label === "string" && data.label.trim().length > 0
          ? data.label.trim()
          : undefined;
      const edge: WhiteboardEdge = label ? { from, to, label } : { from, to };
      edgeMap.set(edgeKey(edge), edge);
      appliedOperations += 1;
    } else if (operation.op === "patch_code") {
      codeSnapshot = applyCodePatch(codeSnapshot, operation.data);
      appliedOperations += 1;
    }
  }

  const prunedTombstones = Object.keys(current.tombstones).length;
  const canonicalNodes = canonicalizeNodes(nodeMap.values());
  const canonicalEdges = canonicalizeEdges(edgeMap.values());
  validateGraph(canonicalNodes, canonicalEdges);

  const nextStateBase: Omit<WhiteboardStatePayload, "snapshotChecksum"> = {
    sessionTitle: current.sessionTitle,
    language: current.language,
    codeSnapshot,
    nodes: canonicalNodes,
    edges: canonicalEdges,
    lamportClock: mergedLamportClock,
    vectorClock: mergedVectorClock,
    tombstones: {},
    operationLog: [],
    compactionCount: current.compactionCount + 1,
    lastClientId: delta.clientId,
    degradedFallbackUsed: true,
    lastAppliedAt: nowIso,
  };

  const snapshotChecksum = computeWhiteboardSnapshotChecksum(nextStateBase);
  const nextState: WhiteboardStatePayload = {
    ...nextStateBase,
    snapshotChecksum,
  };

  return {
    nextState,
    appliedOperations,
    skippedOperations,
    prunedTombstones,
    compacted: true,
    snapshotChecksum,
    degradedFallbackUsed: true,
    causalOrder: compareVectorClocks(current.vectorClock, delta.vectorClock),
  };
}
