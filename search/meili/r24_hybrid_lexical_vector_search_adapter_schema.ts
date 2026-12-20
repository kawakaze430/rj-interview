import { z } from "zod";

export const SearchDocumentSchema = z.object({
  docId: z.string().trim().min(1).max(120),
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(4000),
  embedding: z.array(z.number()).min(2).max(64).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).optional().default([]),
});

export const CreateHybridSearchSchema = z.object({
  query: z.string().trim().min(1).max(500),
  queryEmbedding: z.array(z.number()).min(2).max(64).optional(),
  corpus: z.array(SearchDocumentSchema).min(1).max(100),
  topK: z.number().int().min(1).max(50).default(5),
  rrfK: z.number().int().min(1).max(120).default(60),
  filterTag: z.string().trim().min(1).max(40).optional(),
  simulateDegraded: z.boolean().optional().default(false),
});

export const UpdateHybridSearchSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().min(1),
  syncCheckpointCursor: z.string().trim().min(1).max(120).optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional().default(false),
});

export const DeleteHybridSearchSchema = z.object({
  id: z.string().uuid(),
});

export type SearchDocument = z.infer<typeof SearchDocumentSchema>;
export type CreateHybridSearchInput = z.infer<typeof CreateHybridSearchSchema>;
export type UpdateHybridSearchInput = z.infer<typeof UpdateHybridSearchSchema>;

export interface HybridSearchHit {
  docId: string;
  title: string;
  bm25Score: number;
  cosineScore: number;
  rrfScore: number;
  lexicalRank: number;
  vectorRank: number;
}

export interface HybridSearchPayload {
  query: string;
  mode: "hybrid_rrf" | "lexical_fallback";
  hits: HybridSearchHit[];
  totalCorpusEvaluated: number;
  syncCheckpointCursor: string;
  latencyMs: number;
  reviewerNotes?: string;
  degradedMode: boolean;
  fallbackReason?: string;
}
