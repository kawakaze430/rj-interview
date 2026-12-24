import { computeSha256Hex } from "../../core/shared/production_kernel";
import {
  FEATURE_ID,
  GRAPH_SLA_MS,
  type EnrichGraphRequest,
  type EnrichmentExecutionMode,
  type GraphDirectedEdge,
  type GraphDocumentInput,
  type GraphEdgeInput,
  type GraphEnrichmentPayload,
  type GraphEntityInput,
  type GraphEntityNode,
  type GraphEntityType,
  type RankedContextSnippet,
  type TraversalPathRecord,
} from "./r42_lightrag_multi_hop_context_enrichment_schema";

const STOP_WORDS = new Set<string>([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "has",
  "have",
  "in",
  "is",
  "it",
  "of",
  "on",
  "or",
  "that",
  "the",
  "this",
  "to",
  "was",
  "were",
  "with",
]);

const METRIC_PATTERN = /\b\d+(?:\.\d+)?(?:\s*%|\s*ms|\s*s|\s*x|\s*k|\s*m|\s*b)\b/gi;
const ENTITY_PHRASE_PATTERN =
  /\b([A-Z][a-zA-Z0-9+.#-]*(?:\s+[A-Z][a-zA-Z0-9+.#-]*){0,2})\b/g;

const TECH_TYPE_HINTS: ReadonlyArray<readonly [RegExp, GraphEntityType]> = [
  [/\b(?:kubernetes|docker|redis|postgres|supabase|kafka|aws|gcp|azure|api|service|pipeline)\b/i, "SYSTEM"],
  [/\b(?:typescript|python|react|nextjs|next\.js|sql|graphql|rag|lightrag|llm|typescript)\b/i, "SKILL"],
  [/\b(?:lead|engineer|manager|architect|director|analyst|designer|candidate)\b/i, "ROLE"],
  [/\b(?:latency|throughput|uptime|sla|p95|p99|accuracy|revenue|conversion|roi)\b/i, "METRIC"],
  [/\b(?:ownership|mentoring|collaboration|leadership|communication|conflict)\b/i, "BEHAVIOR"],
];

export interface RunLightRagOptions {
  degradedReason?: string | null;
  now?: () => Date;
}

function normalizeId(raw: string): string {
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return slug.length > 0 ? slug.slice(0, 80) : `node_${computeSha256Hex(raw).slice(0, 12)}`;
}

function tokenize(text: string): string[] {
  const raw = text
    .toLowerCase()
    .replace(/[^a-z0-9%._+-]+/g, " ")
    .split(/\s+/);
  const tokens: string[] = [];
  for (const part of raw) {
    if (part.length < 2) continue;
    if (STOP_WORDS.has(part)) continue;
    tokens.push(part);
  }
  return tokens;
}

function computeLexicalOverlap(queryTokens: readonly string[], text: string): number {
  if (queryTokens.length === 0) return 0;
  const targetTokens = new Set<string>(tokenize(text));
  if (targetTokens.size === 0) return 0;

  let hits = 0;
  for (const token of queryTokens) {
    if (targetTokens.has(token)) {
      hits += 1;
    }
  }
  return Number((hits / queryTokens.length).toFixed(4));
}

function inferEntityType(label: string): GraphEntityType {
  for (const [pattern, type] of TECH_TYPE_HINTS) {
    if (pattern.test(label)) {
      return type;
    }
  }
  if (/\d+(?:\.\d+)?(?:\s*%|\s*ms|\s*s|\s*x)/i.test(label)) {
    return "METRIC";
  }
  return "CONCEPT";
}

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length >= 12);
}

function mergeEntityNode(
  entities: Map<string, GraphEntityNode>,
  candidate: {
    id: string;
    label: string;
    type: GraphEntityType;
    summary: string;
    weight: number;
    aliases: string[];
    sourceDocId?: string;
  },
): GraphEntityNode {
  const existing = entities.get(candidate.id);
  if (!existing) {
    const created: GraphEntityNode = {
      id: candidate.id,
      label: candidate.label,
      type: candidate.type,
      summary: candidate.summary,
      weight: Number(candidate.weight.toFixed(4)),
      aliases: Array.from(new Set(candidate.aliases)),
      sourceDocIds: candidate.sourceDocId ? [candidate.sourceDocId] : [],
      relevanceScore: 0,
    };
    entities.set(candidate.id, created);
    return created;
  }

  existing.weight = Number(Math.min(10, existing.weight + 0.25).toFixed(4));
  if (existing.summary.length === 0 && candidate.summary.length > 0) {
    existing.summary = candidate.summary;
  }
  if (candidate.aliases.length > 0) {
    existing.aliases = Array.from(
      new Set([...existing.aliases, ...candidate.aliases]),
    );
  }
  if (
    candidate.sourceDocId &&
    !existing.sourceDocIds.includes(candidate.sourceDocId)
  ) {
    existing.sourceDocIds.push(candidate.sourceDocId);
  }
  return existing;
}

function buildEntitiesAndEdges(
  documents: readonly GraphDocumentInput[],
  seedEntities: readonly GraphEntityInput[],
  seedEdges: readonly GraphEdgeInput[],
): {
  entities: Map<string, GraphEntityNode>;
  edges: GraphDirectedEdge[];
} {
  const entities = new Map<string, GraphEntityNode>();
  const edgeMap = new Map<string, GraphDirectedEdge>();

  for (const seed of seedEntities) {
    mergeEntityNode(entities, {
      id: normalizeId(seed.id),
      label: seed.label,
      type: seed.type,
      summary: seed.summary ?? `${seed.type}: ${seed.label}`,
      weight: seed.weight ?? 1.0,
      aliases: seed.aliases ?? [seed.label],
    });
  }

  const upsertEdge = (edge: Omit<GraphDirectedEdge, "id">): void => {
    const id = `edge_${computeSha256Hex({
      sourceId: edge.sourceId,
      targetId: edge.targetId,
      relation: edge.relation,
    }).slice(0, 16)}`;

    const existing = edgeMap.get(id);
    if (!existing) {
      edgeMap.set(id, { id, ...edge });
      return;
    }
    existing.weight = Number(Math.min(10, existing.weight + 0.2).toFixed(4));
    if (existing.evidenceSnippet.length === 0 && edge.evidenceSnippet.length > 0) {
      existing.evidenceSnippet = edge.evidenceSnippet;
    }
  };

  for (const doc of documents) {
    const sentences = splitSentences(doc.text);
    for (const sentence of sentences) {
      const sentenceEntityIds: string[] = [];

      ENTITY_PHRASE_PATTERN.lastIndex = 0;
      let phraseMatch = ENTITY_PHRASE_PATTERN.exec(sentence);
      while (phraseMatch !== null) {
        const phrase = phraseMatch[1].trim();
        const normalized = normalizeId(phrase);
        if (phrase.length >= 2 && !STOP_WORDS.has(phrase.toLowerCase())) {
          mergeEntityNode(entities, {
            id: normalized,
            label: phrase,
            type: inferEntityType(phrase),
            summary: sentence.slice(0, 280),
            weight: 1.0,
            aliases: [phrase],
            sourceDocId: doc.id,
          });
          if (!sentenceEntityIds.includes(normalized)) {
            sentenceEntityIds.push(normalized);
          }
        }
        phraseMatch = ENTITY_PHRASE_PATTERN.exec(sentence);
      }

      METRIC_PATTERN.lastIndex = 0;
      let metricMatch = METRIC_PATTERN.exec(sentence);
      while (metricMatch !== null) {
        const metricText = metricMatch[0].trim();
        const normalized = normalizeId(`metric_${metricText}`);
        mergeEntityNode(entities, {
          id: normalized,
          label: metricText,
          type: "METRIC",
          summary: sentence.slice(0, 280),
          weight: 1.15,
          aliases: [metricText],
          sourceDocId: doc.id,
        });
        if (!sentenceEntityIds.includes(normalized)) {
          sentenceEntityIds.push(normalized);
        }
        metricMatch = METRIC_PATTERN.exec(sentence);
      }

      // Connect sequential co-occurring entities with directed edges.
      for (let i = 0; i < sentenceEntityIds.length - 1; i += 1) {
        const sourceId = sentenceEntityIds[i];
        const targetId = sentenceEntityIds[i + 1];
        if (sourceId === targetId) continue;
        upsertEdge({
          sourceId,
          targetId,
          relation: "CO_OCCURS_WITH",
          weight: 0.75,
          evidenceSnippet: sentence.slice(0, 320),
          inferred: true,
        });
      }
    }
  }

  for (const seedEdge of seedEdges) {
    const sourceId = normalizeId(seedEdge.sourceId);
    const targetId = normalizeId(seedEdge.targetId);
    if (!entities.has(sourceId)) {
      mergeEntityNode(entities, {
        id: sourceId,
        label: seedEdge.sourceId,
        type: inferEntityType(seedEdge.sourceId),
        summary: `Referenced entity: ${seedEdge.sourceId}`,
        weight: 0.8,
        aliases: [seedEdge.sourceId],
      });
    }
    if (!entities.has(targetId)) {
      mergeEntityNode(entities, {
        id: targetId,
        label: seedEdge.targetId,
        type: inferEntityType(seedEdge.targetId),
        summary: `Referenced entity: ${seedEdge.targetId}`,
        weight: 0.8,
        aliases: [seedEdge.targetId],
      });
    }
    upsertEdge({
      sourceId,
      targetId,
      relation: seedEdge.relation.toUpperCase().replace(/\s+/g, "_"),
      weight: seedEdge.weight ?? 1.0,
      evidenceSnippet: seedEdge.evidenceSnippet ?? "",
      inferred: false,
    });
  }

  const edges = Array.from(edgeMap.values()).sort((a, b) =>
    a.id.localeCompare(b.id),
  );

  return { entities, edges };
}

interface BfsState {
  nodeId: string;
  hops: number;
  path: string[];
  relations: string[];
  score: number;
}

export function runLightRagEnrichment(
  request: EnrichGraphRequest,
  options: RunLightRagOptions = {},
): GraphEnrichmentPayload {
  const startedAtMs = performance.now();
  const now = options.now ?? (() => new Date());

  const degradedReason =
    options.degradedReason ??
    (request.simulateDegraded ? "SIMULATED_DEGRADED_MODE" : null);
  const degraded = degradedReason !== null;
  const effectiveMaxHops = degraded ? 1 : Math.min(request.maxHops, 2);
  const mode: EnrichmentExecutionMode = degraded
    ? "DEGRADED_LEXICAL_1HOP"
    : "HYBRID_2HOP_GRAPH";

  const { entities, edges } = buildEntitiesAndEdges(
    request.documents,
    request.seedEntities,
    request.seedEdges,
  );

  const queryTokens = Array.from(new Set(tokenize(request.query)));

  // Score every entity for lexical seed relevance.
  const lexicallyMatchedIds = new Set<string>();
  for (const node of Array.from(entities.values())) {
    const searchable = [node.label, node.summary, ...node.aliases].join(" ");
    const overlap = computeLexicalOverlap(queryTokens, searchable);
    if (overlap > 0) {
      lexicallyMatchedIds.add(node.id);
    }
    node.relevanceScore = Number(
      Math.min(1, overlap * 0.85 + Math.min(0.15, node.weight * 0.05)).toFixed(4),
    );
  }

  const adjacency = new Map<string, GraphDirectedEdge[]>();
  for (const edge of edges) {
    const outgoing = adjacency.get(edge.sourceId) ?? [];
    outgoing.push(edge);
    adjacency.set(edge.sourceId, outgoing);
  }

  const rankedSeedNodes = Array.from(entities.values())
    .filter((node) => lexicallyMatchedIds.has(node.id))
    .sort((a, b) => {
      if (b.relevanceScore !== a.relevanceScore) {
        return b.relevanceScore - a.relevanceScore;
      }
      return a.id.localeCompare(b.id);
    })
    .slice(0, Math.max(1, request.topK));

  const fallbackSeeds =
    rankedSeedNodes.length > 0
      ? rankedSeedNodes
      : Array.from(entities.values())
          .sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id))
          .slice(0, 3);

  const visited = new Set<string>();
  const cycleEdgesSkipped: string[] = [];
  let cyclesDetected = 0;
  const traversalPaths: TraversalPathRecord[] = [];
  const nodeHopDistance = new Map<string, number>();

  const queue: BfsState[] = fallbackSeeds.map((node) => ({
    nodeId: node.id,
    hops: 0,
    path: [node.id],
    relations: [],
    score: Math.max(0.2, node.relevanceScore),
  }));

  for (const seed of fallbackSeeds) {
    visited.add(seed.id);
    nodeHopDistance.set(seed.id, 0);
  }

  while (queue.length > 0) {
    const current = queue.shift()!;
    traversalPaths.push({
      nodeIds: current.path,
      relations: current.relations,
      hops: current.hops,
      score: Number(current.score.toFixed(4)),
    });

    if (current.hops >= effectiveMaxHops) {
      continue;
    }

    const outgoing = adjacency.get(current.nodeId) ?? [];
    const hopDecay = current.hops === 0 ? 0.72 : 0.48;

    for (const edge of outgoing) {
      if (
        edge.targetId === edge.sourceId ||
        current.path.includes(edge.targetId)
      ) {
        cyclesDetected += 1;
        cycleEdgesSkipped.push(`${edge.sourceId}->${edge.targetId}:${edge.relation}`);
        continue;
      }

      const nextNode = entities.get(edge.targetId);
      if (!nextNode) continue;

      const edgeLexical = computeLexicalOverlap(
        queryTokens,
        `${edge.relation} ${edge.evidenceSnippet}`,
      );
      const nextScore = Number(
        Math.min(
          1,
          current.score * hopDecay +
            nextNode.relevanceScore * 0.25 +
            edgeLexical * 0.15 +
            Math.min(0.1, edge.weight * 0.03),
        ).toFixed(4),
      );

      if (nextScore > nextNode.relevanceScore) {
        nextNode.relevanceScore = nextScore;
      }

      const existingHop = nodeHopDistance.get(edge.targetId);
      if (existingHop === undefined || current.hops + 1 < existingHop) {
        nodeHopDistance.set(edge.targetId, current.hops + 1);
      }

      if (!visited.has(edge.targetId)) {
        visited.add(edge.targetId);
        queue.push({
          nodeId: edge.targetId,
          hops: current.hops + 1,
          path: [...current.path, edge.targetId],
          relations: [...current.relations, edge.relation],
          score: nextScore,
        });
      }
    }
  }

  const snippetCandidates: RankedContextSnippet[] = [];

  for (const node of Array.from(entities.values())) {
    const hop = nodeHopDistance.get(node.id);
    if (hop === undefined && node.relevanceScore <= 0) continue;
    const effectiveHop = hop ?? effectiveMaxHops;
    snippetCandidates.push({
      id: `snip_ent_${node.id}`,
      sourceType: "ENTITY",
      sourceId: node.id,
      hopDistance: effectiveHop,
      score: node.relevanceScore,
      text: `${node.label} (${node.type}): ${node.summary}`,
    });
  }

  for (const edge of edges) {
    if (!visited.has(edge.sourceId) && !visited.has(edge.targetId)) continue;
    const sourceHop = nodeHopDistance.get(edge.sourceId) ?? 0;
    const overlap = computeLexicalOverlap(
      queryTokens,
      `${edge.relation} ${edge.evidenceSnippet}`,
    );
    const score = Number(
      Math.min(
        1,
        overlap * 0.55 + (degraded ? 0.2 : 0.3) * Math.pow(0.75, sourceHop) + Math.min(0.15, edge.weight * 0.05),
      ).toFixed(4),
    );
    const text =
      edge.evidenceSnippet.length > 0
        ? `[${edge.sourceId} -${edge.relation}-> ${edge.targetId}] ${edge.evidenceSnippet}`
        : `[${edge.sourceId} -${edge.relation}-> ${edge.targetId}]`;
    snippetCandidates.push({
      id: `snip_${edge.id}`,
      sourceType: "EDGE",
      sourceId: edge.id,
      hopDistance: Math.min(effectiveMaxHops, sourceHop + 1),
      score,
      text,
    });
  }

  for (const doc of request.documents) {
    for (let i = 0; i < splitSentences(doc.text).length; i += 1) {
      const sentence = splitSentences(doc.text)[i];
      const overlap = computeLexicalOverlap(queryTokens, sentence);
      if (overlap <= 0) continue;
      snippetCandidates.push({
        id: `snip_doc_${normalizeId(doc.id)}_${i}`,
        sourceType: "DOCUMENT",
        sourceId: doc.id,
        hopDistance: 0,
        score: Number(Math.min(1, overlap * 0.95).toFixed(4)),
        text: doc.title ? `${doc.title}: ${sentence}` : sentence,
      });
    }
  }

  const seenSnippetText = new Set<string>();
  const rankedSnippets = snippetCandidates
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.hopDistance !== b.hopDistance) return a.hopDistance - b.hopDistance;
      return a.id.localeCompare(b.id);
    })
    .filter((snippet) => {
      const key = snippet.text.toLowerCase();
      if (seenSnippetText.has(key)) return false;
      seenSnippetText.add(key);
      return true;
    })
    .slice(0, request.topK);

  const sortedEntities = Array.from(entities.values()).sort((a, b) => {
    if (b.relevanceScore !== a.relevanceScore) {
      return b.relevanceScore - a.relevanceScore;
    }
    return a.id.localeCompare(b.id);
  });

  const sortedPaths = traversalPaths
    .sort((a, b) => b.score - a.score || a.hops - b.hops)
    .slice(0, Math.max(10, request.topK * 2));

  const queryLatencyMs = Number(
    Math.max(0.01, performance.now() - startedAtMs).toFixed(3),
  );
  const withinGraphSla = queryLatencyMs < GRAPH_SLA_MS;

  const graphFingerprint = computeSha256Hex({
    featureId: FEATURE_ID,
    query: request.query,
    mode,
    effectiveMaxHops,
    entityIds: sortedEntities.map((e) => e.id),
    edgeIds: edges.map((e) => e.id),
    cyclesDetected,
  });

  return {
    featureId: FEATURE_ID,
    query: request.query,
    mode,
    degraded,
    degradedReason,
    requestedMaxHops: request.maxHops,
    effectiveMaxHops,
    entityCount: sortedEntities.length,
    edgeCount: edges.length,
    visitedNodeCount: visited.size,
    cyclesDetected,
    cycleEdgesSkipped: Array.from(new Set(cycleEdgesSkipped)),
    queryLatencyMs,
    withinGraphSla,
    slaTargetMs: GRAPH_SLA_MS,
    graphFingerprint,
    entities: sortedEntities,
    edges,
    traversalPaths: sortedPaths,
    rankedSnippets,
    inputSnapshot: {
      query: request.query,
      documents: request.documents,
      seedEntities: request.seedEntities,
      seedEdges: request.seedEdges,
      maxHops: request.maxHops,
      topK: request.topK,
      simulateDegraded: request.simulateDegraded,
    },
    enrichedAt: now().toISOString(),
  };
}
