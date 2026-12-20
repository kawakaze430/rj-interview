import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  API_DESIGN_STUDIO_TABLE_NAME,
  API_LINT_SLA_MS,
  type ApiContractCriterion,
  type ApiCriterionResult,
  type ApiDesignStudioPayload,
  type ApiSpecFormat,
  type CreateApiDesignStudioParsed,
  type MockClientTest,
} from "./live_api_design_contract_review_studio_schema";

export function createApiDesignStudioSupabaseRepository(): CoreStateRepository<ApiDesignStudioPayload> {
  return createSupabaseStateRepository<ApiDesignStudioPayload>(API_DESIGN_STUDIO_TABLE_NAME);
}

interface CriterionRule {
  criterion: ApiContractCriterion;
  test: (content: string, format: ApiSpecFormat) => boolean;
  passFinding: string;
  failFinding: string;
}

const CONTRACT_LINT_RULES: readonly CriterionRule[] = [
  {
    criterion: "versioning",
    test: (content) =>
      /(\/v\d+\b|"version"\s*:|\bversion\s*:|api-version|schemaversion|x-api-version)/i.test(
        content,
      ),
    passFinding: "Explicit API or schema versioning marker detected.",
    failFinding: "Missing API version prefix (e.g. /v1) or explicit schema version field.",
  },
  {
    criterion: "pagination",
    test: (content) =>
      /\b(cursor|next_?cursor|page_?token|next_?token|pageinfo|edges|offset|limit|page_?size)\b/i.test(
        content,
      ),
    passFinding: "Collection pagination primitives detected.",
    failFinding: "Missing cursor/pageToken/offset pagination controls for list operations.",
  },
  {
    criterion: "idempotency",
    test: (content) =>
      /\b(idempotency-?key|clientmutationid|idempotent|request_?idempotency)\b/i.test(content),
    passFinding: "Idempotency key support detected for mutating operations.",
    failFinding: "Missing Idempotency-Key header or clientMutationId for safe retries.",
  },
  {
    criterion: "error_envelope",
    test: (content) =>
      /\b(problem\+json|rfc\s?7807|error_?code|errors?|fault|errorresponse|errormessage)\b/i.test(
        content,
      ),
    passFinding: "Structured error envelope definition detected.",
    failFinding: "Missing structured error envelope (e.g. problem+json or typed error object).",
  },
  {
    criterion: "auth_security",
    test: (content) =>
      /\b(securityschemes|bearerauth|oauth2|apikey|authorization|@auth|jwt|scopes?)\b/i.test(
        content,
      ),
    passFinding: "Authentication and authorization scheme detected.",
    failFinding: "Missing security scheme, OAuth/JWT requirement, or authorization directive.",
  },
  {
    criterion: "rate_limiting",
    test: (content) =>
      /\b(x-ratelimit|ratelimit|retry-after|429|throttle|quota)\b/i.test(content),
    passFinding: "Rate-limiting headers or 429 contract detected.",
    failFinding: "Missing rate-limit headers (X-RateLimit-*, Retry-After) or 429 response.",
  },
  {
    criterion: "input_validation",
    test: (content, format) =>
      format === "GRAPHQL"
        ? /\b(enum|input)\b|[A-Za-z0-9_]+!|@(constraint|pattern|range)/i.test(content)
        : /\b(minlength|maxlength|pattern|minimum|maximum|required|enum|format)\b/i.test(content),
    passFinding: "Explicit input validation constraints detected.",
    failFinding: "Missing input validation constraints (bounds, required fields, pattern, or enums).",
  },
  {
    criterion: "resource_naming",
    test: (content, format) =>
      format === "GRAPHQL"
        ? /\b(type|input|interface)\s+[A-Z][A-Za-z0-9_]*\b/.test(content)
        : /\/[a-z][a-z0-9-]*s(\/|\b|\s|")/.test(content),
    passFinding: "Consistent resource or type naming convention detected.",
    failFinding: "Missing consistent pluralized REST resource paths or PascalCase GraphQL type definitions.",
  },
  {
    criterion: "http_semantics",
    test: (content, format) =>
      format === "GRAPHQL"
        ? /\b(query|mutation|subscription)\b/i.test(content)
        : /\b(get|post|put|patch|delete)\b/i.test(content) &&
          /\b(200|201|202|204|400|401|403|404|409|422)\b/.test(content),
    passFinding: "Proper operation and response semantics detected.",
    failFinding: "Missing standard HTTP method/status semantics or GraphQL root operations.",
  },
  {
    criterion: "documentation",
    test: (content) =>
      /\b(description|summary)\b\s*[:"]|"""|#\s+\S+/i.test(content),
    passFinding: "Inline contract documentation detected.",
    failFinding: "Missing description/summary annotations or schema docstrings.",
  },
  {
    criterion: "observability_trace",
    test: (content) =>
      /\b(x-request-id|x-correlation-id|traceparent|trace-?id|correlation-?id|x-trace-id)\b/i.test(
        content,
      ),
    passFinding: "Distributed tracing and correlation header detected.",
    failFinding: "Missing correlation/trace propagation headers (e.g. traceparent, X-Request-Id).",
  },
  {
    criterion: "backward_compatibility",
    test: (content) =>
      /\b(deprecated|@deprecated|x-sunset|sunset|since|backward|non-breaking|legacy)\b/i.test(
        content,
      ),
    passFinding: "Deprecation or backward-compatibility policy marker detected.",
    failFinding: "Missing deprecation/sunset markers or backward-compatibility guidance.",
  },
];

export interface ContractLintEvaluation {
  criteriaResults: ApiCriterionResult[];
  criteriaPassedCount: number;
  lintLatencyMs: number;
  withinLintSla: boolean;
  mockTestPassRatePct: number;
  architecturalScorePct: number;
}

export function evaluateApiContract(params: {
  schemaContent: string;
  specFormat: ApiSpecFormat;
  mockClientTests: MockClientTest[];
}): ContractLintEvaluation {
  const startedAt = performance.now();
  const criteriaResults: ApiCriterionResult[] = CONTRACT_LINT_RULES.map((rule) => {
    const passed = rule.test(params.schemaContent, params.specFormat);
    return {
      criterion: rule.criterion,
      passed,
      finding: passed ? rule.passFinding : rule.failFinding,
    };
  });
  const elapsedMs = performance.now() - startedAt;
  const lintLatencyMs = Number(Math.max(0.01, elapsedMs).toFixed(3));
  const withinLintSla = lintLatencyMs < API_LINT_SLA_MS;

  const criteriaPassedCount = criteriaResults.filter((item) => item.passed).length;
  const criteriaPassRatePct = (criteriaPassedCount / CONTRACT_LINT_RULES.length) * 100;

  const passedTests = params.mockClientTests.filter((test) => test.passed).length;
  const mockTestPassRatePct = Number(
    ((passedTests / Math.max(1, params.mockClientTests.length)) * 100).toFixed(2),
  );

  const architecturalScorePct = Number(
    Math.min(100, Math.max(0, criteriaPassRatePct * 0.6 + mockTestPassRatePct * 0.4)).toFixed(2),
  );

  return {
    criteriaResults,
    criteriaPassedCount,
    lintLatencyMs,
    withinLintSla,
    mockTestPassRatePct,
    architecturalScorePct,
  };
}

export function buildApiDesignStudioPayload(
  input: CreateApiDesignStudioParsed,
  tenantId: string,
  degradedMode: boolean,
): ApiDesignStudioPayload {
  const lint = evaluateApiContract({
    schemaContent: input.schemaContent,
    specFormat: input.specFormat,
    mockClientTests: input.mockClientTests,
  });

  const schemaDigestSha256 = computeSha256Hex({
    tenantId,
    candidateSessionId: input.candidateSessionId,
    scenarioTitle: input.scenarioTitle,
    specFormat: input.specFormat,
    schemaContent: input.schemaContent,
    mockClientTests: input.mockClientTests,
    criteriaPassedCount: lint.criteriaPassedCount,
    architecturalScorePct: lint.architecturalScorePct,
  });

  return {
    candidateSessionId: input.candidateSessionId,
    scenarioTitle: input.scenarioTitle,
    specFormat: input.specFormat,
    linterMode: degradedMode ? "STATIC_FALLBACK_LINTER" : "LIVE_CONTRACT_LINTER",
    schemaContent: input.schemaContent,
    mockClientTests: input.mockClientTests,
    criteriaPassedCount: lint.criteriaPassedCount,
    criteriaResults: lint.criteriaResults,
    lintLatencyMs: lint.lintLatencyMs,
    withinLintSla: lint.withinLintSla,
    mockTestPassRatePct: lint.mockTestPassRatePct,
    architecturalScorePct: lint.architecturalScorePct,
    schemaDigestSha256,
    degradedMode,
    reviewerNotes: null,
  };
}
