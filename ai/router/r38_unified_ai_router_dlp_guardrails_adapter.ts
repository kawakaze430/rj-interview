import { performance } from "node:perf_hooks";
import type { CoreStateRepository } from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import type {
  AiRoutingTracePayload,
  CreateAiRouteInput,
  DlpFinding,
  ParetoCandidateScore,
  UpdateAiRouteInput,
} from "./r38_unified_ai_router_dlp_guardrails_schema";

export function createAiRouterSupabaseRepository(): CoreStateRepository<AiRoutingTracePayload> {
  return createSupabaseStateRepository<AiRoutingTracePayload>(
    "rj_interview_ai_routing_traces_f10",
  );
}

const MODEL_CATALOG = [
  {
    provider: "openai",
    model: "gpt-4.1",
    tier: "frontier_reasoning" as const,
    costPer1kTokensUsd: 0.012,
    expectedLatencyMs: 950,
    qualityScore: 0.96,
  },
  {
    provider: "google",
    model: "gemini-2.5-pro",
    tier: "frontier_reasoning" as const,
    costPer1kTokensUsd: 0.008,
    expectedLatencyMs: 780,
    qualityScore: 0.94,
  },
  {
    provider: "google",
    model: "gemini-2.5-flash",
    tier: "balanced_general" as const,
    costPer1kTokensUsd: 0.002,
    expectedLatencyMs: 320,
    qualityScore: 0.87,
  },
  {
    provider: "openai",
    model: "gpt-4.1-mini",
    tier: "fast_extraction" as const,
    costPer1kTokensUsd: 0.0012,
    expectedLatencyMs: 240,
    qualityScore: 0.82,
  },
  {
    provider: "r38-local",
    model: "deterministic-heuristic-v1",
    tier: "local_deterministic" as const,
    costPer1kTokensUsd: 0.0,
    expectedLatencyMs: 12,
    qualityScore: 0.72,
  },
] as const;

interface AiTraceConstraints {
  maxCostPer1kTokensUsd?: number;
  maxLatencyMs?: number;
  minQualityScore?: number;
}

export function applyDlpGuardrails(
  rawText: string,
  enforce: boolean,
): { sanitized: string; findings: DlpFinding[]; redacted: boolean } {
  if (!enforce) {
    return { sanitized: rawText, findings: [], redacted: false };
  }

  let sanitized = rawText;
  const findings: DlpFinding[] = [];

  const rules: Array<{ category: DlpFinding["category"]; regex: RegExp; replacement: string }> = [
    {
      category: "api_key",
      regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
      replacement: "[DLP_REDACTED_PRIVATE_KEY]",
    },
    {
      category: "api_key",
      regex: /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
      replacement: "[DLP_REDACTED_TOKEN]",
    },
    {
      category: "api_key",
      regex: /\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
      replacement: "[DLP_REDACTED_JWT]",
    },
    {
      category: "api_key",
      regex: /\b(?:sk-|dlv_|ghp_|AKIA)[A-Za-z0-9_\-]{8,}\b/g,
      replacement: "[DLP_REDACTED_SECRET]",
    },
    {
      category: "email",
      regex: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
      replacement: "[DLP_REDACTED_EMAIL]",
    },
    {
      category: "ssn",
      regex: /\b\d{3}-\d{2}-\d{4}\b/g,
      replacement: "[DLP_REDACTED_SSN]",
    },
    {
      category: "ssn",
      regex: /\b((?:ssn|social(?:\s+security)?(?:\s+number)?)\s*[:#=-]?\s*)\d{9}\b/gi,
      replacement: "$1[DLP_REDACTED_SSN]",
    },
    {
      category: "api_key",
      regex: /\b(?:\d[ -]*?){13,19}\b/g,
      replacement: "[DLP_REDACTED_CREDIT_CARD]",
    },
    {
      category: "api_key",
      regex: /\b(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b/g,
      replacement: "[DLP_REDACTED_IPV4]",
    },
    {
      category: "phone",
      regex: /\+?\d[\d\s\-()]{8,}\d/g,
      replacement: "[DLP_REDACTED_PHONE]",
    },
  ];

  for (const rule of rules) {
    const matches = sanitized.match(rule.regex);
    if (matches && matches.length > 0) {
      findings.push({ category: rule.category, count: matches.length });
      sanitized = sanitized.replace(rule.regex, rule.replacement);
    }
  }

  return { sanitized, findings, redacted: findings.length > 0 };
}

function scoreParetoCandidates(
  maxCostPer1kTokensUsd: number,
  maxLatencyMs: number,
  minQualityScore: number,
  degradedMode: boolean,
): { selected: ParetoCandidateScore; all: ParetoCandidateScore[] } {
  const scored: ParetoCandidateScore[] = MODEL_CATALOG.map((m) => {
    const feasible =
      !degradedMode
        ? m.costPer1kTokensUsd <= maxCostPer1kTokensUsd &&
          m.expectedLatencyMs <= maxLatencyMs &&
          m.qualityScore >= minQualityScore
        : m.tier === "local_deterministic";

    const costNorm = 1 - Math.min(1, m.costPer1kTokensUsd / 0.02);
    const latNorm = 1 - Math.min(1, m.expectedLatencyMs / 2000);
    const paretoScore = Number(
      (0.5 * m.qualityScore + 0.3 * costNorm + 0.2 * latNorm).toFixed(4),
    );
    return {
      ...m,
      paretoScore,
      feasible,
    };
  });

  const feasiblePool = scored.filter((c) => c.feasible);
  const selected = (feasiblePool.length > 0 ? feasiblePool : [scored[scored.length - 1]]).sort(
    (a, b) => b.paretoScore - a.paretoScore,
  )[0];

  return { selected, all: scored };
}

export function routeAiRequestWithDlp(
  input: CreateAiRouteInput,
  degradedMode: boolean,
  fallbackReason?: string,
): AiRoutingTracePayload {
  const t0 = performance.now();
  const dlp = applyDlpGuardrails(input.prompt, input.enforceDlpRedaction);
  const { selected, all } = scoreParetoCandidates(
    input.maxCostPer1kTokensUsd,
    input.maxLatencyMs,
    input.minQualityScore,
    degradedMode,
  );
  const routerOverheadMs = Number((performance.now() - t0).toFixed(3));

  return {
    taskKind: input.taskKind,
    sanitizedPrompt: dlp.sanitized,
    dlpFindings: dlp.findings,
    dlpRedacted: dlp.redacted,
    selectedModel: selected,
    candidatesEvaluated: all,
    routerOverheadMs,
    degradedMode,
    ...(fallbackReason ? { fallbackReason } : {}),
  };
}

export function rerouteAiTrace(
  existing: AiRoutingTracePayload,
  input: UpdateAiRouteInput,
  degradedMode: boolean,
  fallbackReason?: string,
): AiRoutingTracePayload {
  const t0 = performance.now();
  const storedConstraints = existing as AiRoutingTracePayload & AiTraceConstraints;
  const maxCostPer1kTokensUsd =
    input.maxCostPer1kTokensUsd ?? storedConstraints.maxCostPer1kTokensUsd ?? 0.015;
  const maxLatencyMs =
    input.maxLatencyMs ?? storedConstraints.maxLatencyMs ?? 1200;
  const minQualityScore =
    storedConstraints.minQualityScore ?? existing.selectedModel.qualityScore ?? 0.7;

  const { selected, all } = scoreParetoCandidates(
    maxCostPer1kTokensUsd,
    maxLatencyMs,
    minQualityScore,
    degradedMode,
  );
  const routerOverheadMs = Number((performance.now() - t0).toFixed(3));

  return {
    ...existing,
    selectedModel: selected,
    candidatesEvaluated: all,
    routerOverheadMs,
    ...(input.reviewerOverrideNote !== undefined
      ? { reviewerOverrideNote: input.reviewerOverrideNote }
      : {}),
    degradedMode,
    ...(fallbackReason ? { fallbackReason } : {}),
  };
}
