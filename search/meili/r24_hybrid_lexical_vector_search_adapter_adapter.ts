import { performance } from "node:perf_hooks";
import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import type {
  CreateHybridSearchInput,
  HybridSearchHit,
  HybridSearchPayload,
  UpdateHybridSearchInput,
} from "./r24_hybrid_lexical_vector_search_adapter_schema";

export function createHybridSearchSupabaseRepository(): CoreStateRepository<HybridSearchPayload> {
  return createSupabaseStateRepository<HybridSearchPayload>(
    "rj_interview_search_sync_checkpoints_f14",
  );
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1);
}

function bm25Score(queryTokens: string[], docText: string, avgDocLen: number): number {
  const docTokens = tokenize(docText);
  if (docTokens.length === 0 || queryTokens.length === 0) return 0;
  const freq = new Map<string, number>();
  for (const tok of docTokens) {
    freq.set(tok, (freq.get(tok) ?? 0) + 1);
  }
  const k1 = 1.5;
  const b = 0.75;
  let score = 0;
  for (const q of queryTokens) {
    const tf = freq.get(q) ?? 0;
    if (tf === 0) continue;
    const denom = tf + k1 * (1 - b + b * (docTokens.length / Math.max(1, avgDocLen)));
    score += (tf * (k1 + 1)) / denom;
  }
  return Number(score.toFixed(4));
}

function cosineSimilarity(a: number[] | undefined, b: number[] | undefined): number {
  if (!a || !b || a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return Number((dot / (Math.sqrt(na) * Math.sqrt(nb))).toFixed(4));
}

export function runHybridSearch(
  input: CreateHybridSearchInput,
  degradedMode: boolean,
  fallbackReason?: string,
): HybridSearchPayload {
  const t0 = performance.now();
  const filtered = input.filterTag
    ? input.corpus.filter((d) => d.tags.includes(input.filterTag as string))
    : input.corpus;

  const qTokens = tokenize(input.query);
  const avgDocLen =
    filtered.reduce((sum, d) => sum + tokenize(`${d.title} ${d.body}`).length, 0) /
    Math.max(1, filtered.length);

  const scored = filtered.map((doc) => ({
    docId: doc.docId,
    title: doc.title,
    bm25Score: bm25Score(qTokens, `${doc.title} ${doc.body}`, avgDocLen),
    cosineScore: degradedMode
      ? 0
      : cosineSimilarity(input.queryEmbedding, doc.embedding),
  }));

  const byLexical = [...scored].sort((a, b) => b.bm25Score - a.bm25Score);
  const byVector = [...scored].sort((a, b) => b.cosineScore - a.cosineScore);

  const lexRank = new Map<string, number>();
  const vecRank = new Map<string, number>();
  byLexical.forEach((d, idx) => lexRank.set(d.docId, idx + 1));
  byVector.forEach((d, idx) => vecRank.set(d.docId, idx + 1));

  const hits: HybridSearchHit[] = scored
    .map((d) => {
      const lr = lexRank.get(d.docId) ?? scored.length;
      const vr = vecRank.get(d.docId) ?? scored.length;
      const rrfScore = degradedMode
        ? Number((1 / (input.rrfK + lr)).toFixed(6))
        : Number((1 / (input.rrfK + lr) + 1 / (input.rrfK + vr)).toFixed(6));
      return {
        ...d,
        lexicalRank: lr,
        vectorRank: vr,
        rrfScore,
      };
    })
    .sort((a, b) => b.rrfScore - a.rrfScore)
    .slice(0, input.topK);

  const latencyMs = Number((performance.now() - t0).toFixed(3));
  const syncCheckpointCursor = computeSha256Hex({
    query: input.query,
    count: filtered.length,
    mode: degradedMode ? "lexical_fallback" : "hybrid_rrf",
  }).slice(0, 24);

  return {
    query: input.query,
    mode: degradedMode ? "lexical_fallback" : "hybrid_rrf",
    hits,
    totalCorpusEvaluated: filtered.length,
    syncCheckpointCursor,
    latencyMs,
    degradedMode,
    ...(fallbackReason ? { fallbackReason } : {}),
  };
}

export function updateHybridSearchCheckpoint(
  existing: HybridSearchPayload,
  input: UpdateHybridSearchInput,
  degradedMode: boolean,
  fallbackReason?: string,
): HybridSearchPayload {
  return {
    ...existing,
    ...(input.syncCheckpointCursor !== undefined
      ? { syncCheckpointCursor: input.syncCheckpointCursor }
      : {}),
    ...(input.reviewerNotes !== undefined
      ? { reviewerNotes: input.reviewerNotes }
      : {}),
    degradedMode,
    ...(fallbackReason ? { fallbackReason } : {}),
  };
}
