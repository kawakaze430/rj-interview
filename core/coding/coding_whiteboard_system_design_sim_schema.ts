import { z } from "zod";

export const WHITEBOARD_LANGUAGES = [
  "typescript",
  "python",
  "go",
  "sql",
  "architecture",
] as const;

export const WhiteboardLanguageSchema = z.enum(WHITEBOARD_LANGUAGES);

export const WhiteboardNodeSchema = z.object({
  id: z.string().trim().min(1).max(128),
  label: z.string().trim().min(1).max(200),
  kind: z.string().trim().min(1).max(64),
  x: z.number().finite(),
  y: z.number().finite(),
});

export const WhiteboardEdgeSchema = z.object({
  from: z.string().trim().min(1).max(128),
  to: z.string().trim().min(1).max(128),
  label: z.string().trim().max(200).optional(),
});

export const VectorClockSchema = z.record(
  z.string().trim().min(1).max(128),
  z.number().int().nonnegative(),
);

export const CreateWhiteboardSessionSchema = z.object({
  sessionTitle: z.string().trim().min(1).max(200),
  language: WhiteboardLanguageSchema,
  codeSnapshot: z.string().max(200_000).default(""),
  nodes: z.array(WhiteboardNodeSchema).max(500).default([]),
  edges: z.array(WhiteboardEdgeSchema).max(1_000).default([]),
  clientId: z.string().trim().min(1).max(128),
  vectorClock: VectorClockSchema.optional(),
  simulateDegraded: z.boolean().optional(),
});

export const WHITEBOARD_OPERATION_TYPES = [
  "upsert_node",
  "remove_node",
  "upsert_edge",
  "patch_code",
] as const;

export const WhiteboardOperationTypeSchema = z.enum(WHITEBOARD_OPERATION_TYPES);

export const WhiteboardOperationSchema = z.object({
  op: WhiteboardOperationTypeSchema,
  targetId: z.string().trim().min(1).max(256),
  data: z.record(z.string(), z.unknown()).optional(),
});

export const ApplyWhiteboardDeltaSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  clientId: z.string().trim().min(1).max(128),
  lamportClock: z.number().int().nonnegative(),
  vectorClock: VectorClockSchema,
  operations: z.array(WhiteboardOperationSchema).min(1).max(500),
  compactSnapshot: z.boolean().optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteWhiteboardSessionSchema = z.object({
  id: z.string().uuid(),
});

export type WhiteboardLanguage = z.infer<typeof WhiteboardLanguageSchema>;
export type WhiteboardNode = z.infer<typeof WhiteboardNodeSchema>;
export type WhiteboardEdge = z.infer<typeof WhiteboardEdgeSchema>;
export type WhiteboardOperationType = z.infer<
  typeof WhiteboardOperationTypeSchema
>;
export type WhiteboardOperation = z.infer<typeof WhiteboardOperationSchema>;
export type CreateWhiteboardSessionInput = z.infer<
  typeof CreateWhiteboardSessionSchema
>;
export type ApplyWhiteboardDeltaInput = z.infer<
  typeof ApplyWhiteboardDeltaSchema
>;
export type DeleteWhiteboardSessionInput = z.infer<
  typeof DeleteWhiteboardSessionSchema
>;

export interface WhiteboardTombstone {
  targetId: string;
  lamportClock: number;
  clientId: string;
  removedAt: string;
}

export interface WhiteboardOperationLogEntry {
  op: WhiteboardOperationType;
  targetId: string;
  clientId: string;
  lamportClock: number;
  appliedAt: string;
}

export interface WhiteboardStatePayload {
  sessionTitle: string;
  language: WhiteboardLanguage;
  codeSnapshot: string;
  nodes: WhiteboardNode[];
  edges: WhiteboardEdge[];
  lamportClock: number;
  vectorClock: Record<string, number>;
  tombstones: Record<string, WhiteboardTombstone>;
  operationLog: WhiteboardOperationLogEntry[];
  compactionCount: number;
  lastClientId: string;
  snapshotChecksum: string;
  degradedFallbackUsed: boolean;
  lastAppliedAt: string;
}

export type WhiteboardCausalOrder =
  | "CAUSAL_ADVANCE"
  | "CONCURRENT_MERGED"
  | "STALE_RECONCILED";

export interface WhiteboardDeltaResult {
  nextState: WhiteboardStatePayload;
  appliedOperations: number;
  skippedOperations: number;
  prunedTombstones: number;
  compacted: boolean;
  snapshotChecksum: string;
  degradedFallbackUsed: boolean;
  causalOrder: WhiteboardCausalOrder;
}
