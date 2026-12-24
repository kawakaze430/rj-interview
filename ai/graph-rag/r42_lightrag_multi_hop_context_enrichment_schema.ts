import { z } from "zod";
import type {
  CloudEventEnvelope,
  CoreStateRow,
} from "../../core/shared/production_kernel";
import type { CoreStateTableName } from "../../core/shared/supabase_state_repository";

export const FEATURE_ID = "R04-F28" as const;

export const TABLE_NAME: CoreStateTableName =
  "rj_interview_graph_sync_entities_f28";

export const EVENT_TYPE =
  "com.vitatalent.r04.r42_lightrag_multi_hop_context_enrichment.v1" as const;

export const EVENT_SOURCE =
  "/rj-interview/r04/r42-lightrag-multi-hop-context-enrichment" as const;

export const GRAPH_SLA_MS = 200;
export const DEFAULT_MAX_HOPS = 2;

export const graphEntityTypeSchema = z.enum([
  "SKILL",
  "PROJECT",
  "ROLE",
  "METRIC",
  "BEHAVIOR",
  "CONCEPT",
  "SYSTEM",
  "ORGANIZATION",
]);

export type GraphEntityType = z.infer<typeof graphEntityTypeSchema>;

export const graphEntityInputSchema = z.object({
  id: z.string().trim().min(1).max(160),
  label: z.string().trim().min(1).max(200),
  type: graphEntityTypeSchema.default("CONCEPT"),
  summary: z.string().trim().max(1000).optional(),
  weight: z.number().min(0).max(10).optional(),
  aliases: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
});

export type GraphEntityInput = z.infer<typeof graphEntityInputSchema>;

export const graphEdgeInputSchema = z.object({
  sourceId: z.string().trim().min(1).max(160),
  targetId: z.string().trim().min(1).max(160),
  relation: z.string().trim().min(1).max(120),
  weight: z.number().min(0.05).max(10).optional(),
  evidenceSnippet: z.string().trim().max(1000).optional(),
});

export type GraphEdgeInput = z.infer<typeof graphEdgeInputSchema>;

export const graphDocumentInputSchema = z.object({
  id: z.string().trim().min(1).max(160),
  title: z.string().trim().max(240).optional(),
  text: z.string().trim().min(1).max(12000),
});

export type GraphDocumentInput = z.infer<typeof graphDocumentInputSchema>;

export const enrichGraphRequestSchema = z.object({
  query: z.string().trim().min(1).max(2000),
  documents: z.array(graphDocumentInputSchema).max(50).default([]),
  seedEntities: z.array(graphEntityInputSchema).max(100).default([]),
  seedEdges: z.array(graphEdgeInputSchema).max(200).default([]),
  maxHops: z.number().int().min(1).max(2).default(DEFAULT_MAX_HOPS),
  topK: z.number().int().min(1).max(25).default(8),
  simulateDegraded: z.boolean().default(false),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
});

export type EnrichGraphRequest = z.infer<typeof enrichGraphRequestSchema>;

export const updateGraphEnrichmentSchema = z.object({
  id: z.string().trim().min(1).max(200),
  expectedVersion: z.number().int().min(1),
  query: z.string().trim().min(1).max(2000).optional(),
  documents: z.array(graphDocumentInputSchema).max(50).optional(),
  seedEntities: z.array(graphEntityInputSchema).max(100).optional(),
  seedEdges: z.array(graphEdgeInputSchema).max(200).optional(),
  maxHops: z.number().int().min(1).max(2).optional(),
  topK: z.number().int().min(1).max(25).optional(),
  simulateDegraded: z.boolean().optional(),
});

export type UpdateGraphEnrichmentRequest = z.infer<
  typeof updateGraphEnrichmentSchema
>;

export const listGraphEnrichmentQuerySchema = z.object({
  id: z.string().trim().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const deleteGraphEnrichmentQuerySchema = z.object({
  id: z.string().trim().min(1).max(200),
});

export type EnrichmentExecutionMode =
  | "HYBRID_2HOP_GRAPH"
  | "DEGRADED_LEXICAL_1HOP";

export interface GraphEntityNode {
  id: string;
  label: string;
  type: GraphEntityType;
  summary: string;
  weight: number;
  aliases: string[];
  sourceDocIds: string[];
  relevanceScore: number;
}

export interface GraphDirectedEdge {
  id: string;
  sourceId: string;
  targetId: string;
  relation: string;
  weight: number;
  evidenceSnippet: string;
  inferred: boolean;
}

export interface TraversalPathRecord {
  nodeIds: string[];
  relations: string[];
  hops: number;
  score: number;
}

export interface RankedContextSnippet {
  id: string;
  sourceType: "ENTITY" | "EDGE" | "DOCUMENT";
  sourceId: string;
  hopDistance: number;
  score: number;
  text: string;
}

export interface GraphEnrichmentInputSnapshot {
  query: string;
  documents: GraphDocumentInput[];
  seedEntities: GraphEntityInput[];
  seedEdges: GraphEdgeInput[];
  maxHops: number;
  topK: number;
  simulateDegraded: boolean;
}

export interface GraphEnrichmentPayload {
  featureId: typeof FEATURE_ID;
  query: string;
  mode: EnrichmentExecutionMode;
  degraded: boolean;
  degradedReason: string | null;
  requestedMaxHops: number;
  effectiveMaxHops: number;
  entityCount: number;
  edgeCount: number;
  visitedNodeCount: number;
  cyclesDetected: number;
  cycleEdgesSkipped: string[];
  queryLatencyMs: number;
  withinGraphSla: boolean;
  slaTargetMs: number;
  graphFingerprint: string;
  entities: GraphEntityNode[];
  edges: GraphDirectedEdge[];
  traversalPaths: TraversalPathRecord[];
  rankedSnippets: RankedContextSnippet[];
  inputSnapshot: GraphEnrichmentInputSnapshot;
  enrichedAt: string;
}

export interface GraphEnrichmentEventData {
  featureId: typeof FEATURE_ID;
  resourceId: string;
  mode: EnrichmentExecutionMode;
  degraded: boolean;
  entityCount: number;
  edgeCount: number;
  cyclesDetected: number;
  queryLatencyMs: number;
  withinGraphSla: boolean;
  graphFingerprint: string;
}

export interface GraphEnrichmentExecutionResult {
  data: CoreStateRow<GraphEnrichmentPayload>;
  event: CloudEventEnvelope<GraphEnrichmentEventData>;
  replayed: boolean;
}
