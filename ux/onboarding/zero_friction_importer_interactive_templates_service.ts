import crypto from "node:crypto";
import {
  buildCloudEvent,
  computeSha256Hex,
  DomainError,
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
  type CloudEventEnvelope,
  type CoreExecutionStatus,
  type CoreStateRepository,
  type CoreStateRow,
} from "../../core/shared/production_kernel";
import {
  createOnboardingTemplateAdapter,
  type OnboardingTemplateRepositoryAdapter,
} from "./zero_friction_importer_interactive_templates_adapter";
import {
  ALLOWED_STAGE_TRANSITIONS,
  EVENT_SOURCE,
  EVENT_TYPE,
  FEATURE_ID,
  LCP_BUDGET_MS,
  NormalizedTemplateItemSchema,
  type CreateOnboardingTemplateInput,
  type DifficultyLevel,
  type GetOnboardingTemplateQuery,
  type ImportFormat,
  type NormalizedTemplateItem,
  type OnboardingStage,
  type OnboardingTemplatePayload,
  type PatchOnboardingTemplateInput,
  type ProgressiveDisclosureState,
  type TemplatePreset,
  type ValidationDiagnostic,
} from "./zero_friction_importer_interactive_templates_schema";

export interface ActorContext {
  tenantId: string;
  actorId: string;
}

export interface OnboardingTemplateOperationResult {
  replayed: boolean;
  record: CoreStateRow<OnboardingTemplatePayload>;
  event: CloudEventEnvelope<Record<string, unknown>>;
  rateLimitRemaining: number;
}

export interface OnboardingTemplateListResult {
  items: CoreStateRow<OnboardingTemplatePayload>[];
  totalConsumedUnits: number;
  rateLimitRemaining: number;
}

export interface OnboardingTemplateDeleteResult {
  deleted: boolean;
  id: string;
  event: CloudEventEnvelope<Record<string, unknown>>;
  rateLimitRemaining: number;
}

export interface OnboardingTemplateServiceDeps {
  repository?: CoreStateRepository<OnboardingTemplatePayload>;
  adapter?: OnboardingTemplateRepositoryAdapter;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

export interface ParsedImportPack {
  items: NormalizedTemplateItem[];
  diagnostics: ValidationDiagnostic[];
  rawByteLength: number;
  sourceContentSha256: string;
}

const PRESET_TEMPLATES: Record<
  Exclude<TemplatePreset, "custom">,
  readonly NormalizedTemplateItem[]
> = {
  frontend_system_design: [
    {
      id: "fe-sys-1",
      prompt:
        "Design a collaborative real-time document editor with offline conflict resolution.",
      competency: "Frontend Architecture",
      weight: 2,
      maxScore: 5,
      rubricAnchors: [
        "Identifies CRDT or OT trade-offs",
        "Addresses optimistic UI and local persistence",
        "Defines rendering performance budget under 1200ms LCP",
      ],
      timeboxMinutes: 20,
      difficulty: "senior",
    },
    {
      id: "fe-sys-2",
      prompt:
        "Explain how you would enforce accessibility and keyboard navigation across dynamic modals.",
      competency: "Accessibility & UX Craft",
      weight: 1.5,
      maxScore: 5,
      rubricAnchors: [
        "Focus trap and return-focus lifecycle",
        "ARIA roles and live region announcements",
        "Automated and manual verification workflow",
      ],
      timeboxMinutes: 15,
      difficulty: "mid",
    },
  ],
  backend_distributed_systems: [
    {
      id: "be-sys-1",
      prompt:
        "Architect a multi-tenant idempotent webhook ingestion pipeline with dead-letter recovery.",
      competency: "Distributed Reliability",
      weight: 2.5,
      maxScore: 5,
      rubricAnchors: [
        "Idempotency key scoping per tenant",
        "Backpressure, circuit breaking, and retry jitter",
        "Observability SLOs and replay tooling",
      ],
      timeboxMinutes: 25,
      difficulty: "senior",
    },
    {
      id: "be-sys-2",
      prompt:
        "Diagnose a database hot-partition bottleneck under burst write traffic.",
      competency: "Storage & Performance",
      weight: 2,
      maxScore: 5,
      rubricAnchors: [
        "Identifies shard key skew and lock contention",
        "Proposes partitioning or write-batching strategy",
        "Quantifies latency and consistency trade-offs",
      ],
      timeboxMinutes: 20,
      difficulty: "staff",
    },
  ],
  behavioral_star_leadership: [
    {
      id: "beh-star-1",
      prompt:
        "Describe a time you resolved a high-stakes technical disagreement across two engineering teams.",
      competency: "Cross-Functional Leadership",
      weight: 2,
      maxScore: 5,
      rubricAnchors: [
        "Clear Situation and Task framing",
        "Specific personal Actions with data-backed alignment",
        "Measurable Result and follow-up retrospection",
      ],
      timeboxMinutes: 15,
      difficulty: "senior",
    },
  ],
  product_case_study: [
    {
      id: "prod-case-1",
      prompt:
        "Reduce first-session onboarding drop-off for a B2B SaaS rubric builder by 30%.",
      competency: "Product Strategy",
      weight: 2,
      maxScore: 5,
      rubricAnchors: [
        "Diagnoses funnel friction and time-to-value",
        "Applies progressive disclosure and interactive templates",
        "Defines guardrail metrics and experiment rollout",
      ],
      timeboxMinutes: 20,
      difficulty: "mid",
    },
  ],
};

const DEGRADED_FALLBACK_ITEM: NormalizedTemplateItem = {
  id: "fallback-quick-start-1",
  prompt:
    "Walk through a recent project where you balanced delivery speed with production reliability.",
  competency: "Core Engineering Execution",
  weight: 1,
  maxScore: 5,
  rubricAnchors: [
    "Clear problem statement and constraints",
    "Concrete engineering trade-offs",
    "Verified production outcome",
  ],
  timeboxMinutes: 15,
  difficulty: "mid",
};

function normalizeDifficulty(value: string | undefined): DifficultyLevel {
  const lowered = (value ?? "mid").trim().toLowerCase();
  if (
    lowered === "junior" ||
    lowered === "mid" ||
    lowered === "senior" ||
    lowered === "staff"
  ) {
    return lowered;
  }
  return "mid";
}

function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      cells.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function parseCsvPack(
  rawContent: string,
  diagnostics: ValidationDiagnostic[],
): NormalizedTemplateItem[] {
  const lines = rawContent
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) {
    throw new DomainError(
      "EMPTY_IMPORT_CONTENT",
      "CSV import content must contain at least one question row.",
      400,
    );
  }

  const firstCells = splitCsvLine(lines[0]).map((c) => c.toLowerCase());
  const hasHeader =
    firstCells.includes("prompt") ||
    firstCells.includes("question") ||
    firstCells.includes("competency");

  const startIndex = hasHeader ? 1 : 0;
  if (startIndex >= lines.length) {
    throw new DomainError(
      "EMPTY_IMPORT_CONTENT",
      "CSV header found with no question rows beneath it.",
      400,
    );
  }

  const items: NormalizedTemplateItem[] = [];
  for (let i = startIndex; i < lines.length; i += 1) {
    const cols = splitCsvLine(lines[i]);
    const prompt = cols[0]?.trim() ?? "";
    if (!prompt) {
      diagnostics.push({
        severity: "warning",
        code: "SKIPPED_EMPTY_PROMPT",
        message: `Skipped CSV row ${i + 1} because prompt was empty.`,
        lineNumber: i + 1,
      });
      continue;
    }

    const competency = cols[1]?.trim() || "General Competency";
    const parsedWeight = Number(cols[2]);
    const weight =
      Number.isFinite(parsedWeight) && parsedWeight >= 0.1 && parsedWeight <= 10
        ? parsedWeight
        : 1;
    const parsedMaxScore = Number(cols[3]);
    const maxScore =
      Number.isInteger(parsedMaxScore) &&
      parsedMaxScore >= 1 &&
      parsedMaxScore <= 10
        ? parsedMaxScore
        : 5;
    const anchorsRaw = cols[4]?.trim() ?? "";
    const rubricAnchors = anchorsRaw
      ? anchorsRaw
          .split("|")
          .map((a) => a.trim())
          .filter((a) => a.length > 0)
      : ["Demonstrates structured reasoning and verifiable examples"];
    const parsedTimebox = Number(cols[5]);
    const timeboxMinutes =
      Number.isInteger(parsedTimebox) &&
      parsedTimebox >= 1 &&
      parsedTimebox <= 120
        ? parsedTimebox
        : 15;
    const difficulty = normalizeDifficulty(cols[6]);

    items.push(
      NormalizedTemplateItemSchema.parse({
        id: `csv-q-${items.length + 1}`,
        prompt,
        competency,
        weight,
        maxScore,
        rubricAnchors: rubricAnchors.slice(0, 10),
        timeboxMinutes,
        difficulty,
      }),
    );
  }

  if (items.length === 0) {
    throw new DomainError(
      "INVALID_IMPORT_PACK",
      "No valid interview questions could be normalized from CSV content.",
      400,
    );
  }

  return items;
}

function parseJsonPack(
  rawContent: string,
  diagnostics: ValidationDiagnostic[],
): NormalizedTemplateItem[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawContent);
  } catch {
    throw new DomainError(
      "INVALID_JSON_IMPORT",
      "Import content is not valid JSON.",
      400,
    );
  }

  const rawItems: unknown[] = Array.isArray(parsed)
    ? parsed
    : typeof parsed === "object" &&
        parsed !== null &&
        Array.isArray((parsed as { items?: unknown }).items)
      ? ((parsed as { items: unknown[] }).items)
      : typeof parsed === "object" &&
          parsed !== null &&
          Array.isArray((parsed as { questions?: unknown }).questions)
        ? ((parsed as { questions: unknown[] }).questions)
        : [];

  if (rawItems.length === 0) {
    throw new DomainError(
      "INVALID_IMPORT_PACK",
      "JSON import must be a non-empty array or contain an 'items' or 'questions' array.",
      400,
    );
  }

  const items: NormalizedTemplateItem[] = [];
  for (let idx = 0; idx < rawItems.length; idx += 1) {
    const entry = rawItems[idx];
    if (typeof entry !== "object" || entry === null) {
      diagnostics.push({
        severity: "warning",
        code: "SKIPPED_NON_OBJECT_ITEM",
        message: `Skipped non-object JSON entry at index ${idx}.`,
      });
      continue;
    }

    const record = entry as Record<string, unknown>;
    const promptCandidate =
      typeof record.prompt === "string"
        ? record.prompt.trim()
        : typeof record.question === "string"
          ? record.question.trim()
          : "";

    if (!promptCandidate) {
      diagnostics.push({
        severity: "warning",
        code: "SKIPPED_EMPTY_PROMPT",
        message: `Skipped JSON entry at index ${idx} missing prompt/question.`,
      });
      continue;
    }

    const competency =
      typeof record.competency === "string" && record.competency.trim()
        ? record.competency.trim()
        : "General Competency";
    const weightNum = Number(record.weight);
    const weight =
      Number.isFinite(weightNum) && weightNum >= 0.1 && weightNum <= 10
        ? weightNum
        : 1;
    const maxScoreNum = Number(record.maxScore);
    const maxScore =
      Number.isInteger(maxScoreNum) && maxScoreNum >= 1 && maxScoreNum <= 10
        ? maxScoreNum
        : 5;
    const rawAnchors = Array.isArray(record.rubricAnchors)
      ? record.rubricAnchors
          .filter((a): a is string => typeof a === "string" && a.trim().length > 0)
          .map((a) => a.trim())
      : [];
    const rubricAnchors =
      rawAnchors.length > 0
        ? rawAnchors.slice(0, 10)
        : ["Demonstrates clear signal against role expectations"];
    const timeboxNum = Number(record.timeboxMinutes);
    const timeboxMinutes =
      Number.isInteger(timeboxNum) && timeboxNum >= 1 && timeboxNum <= 120
        ? timeboxNum
        : 15;
    const difficulty = normalizeDifficulty(
      typeof record.difficulty === "string" ? record.difficulty : undefined,
    );
    const id =
      typeof record.id === "string" && record.id.trim().length > 0
        ? record.id.trim().slice(0, 128)
        : `json-q-${items.length + 1}`;

    items.push(
      NormalizedTemplateItemSchema.parse({
        id,
        prompt: promptCandidate,
        competency,
        weight,
        maxScore,
        rubricAnchors,
        timeboxMinutes,
        difficulty,
      }),
    );
  }

  if (items.length === 0) {
    throw new DomainError(
      "INVALID_IMPORT_PACK",
      "No valid interview questions could be normalized from JSON content.",
      400,
    );
  }

  return items;
}

function parseMarkdownPack(
  rawContent: string,
  diagnostics: ValidationDiagnostic[],
): NormalizedTemplateItem[] {
  const lines = rawContent.split(/\r?\n/);
  const items: NormalizedTemplateItem[] = [];

  let currentCompetency = "General Competency";
  let currentPrompt: string | null = null;
  let currentAnchors: string[] = [];

  const flushCurrent = (): void => {
    if (!currentPrompt) return;
    items.push(
      NormalizedTemplateItemSchema.parse({
        id: `md-q-${items.length + 1}`,
        prompt: currentPrompt,
        competency: currentCompetency,
        weight: 1,
        maxScore: 5,
        rubricAnchors:
          currentAnchors.length > 0
            ? currentAnchors.slice(0, 10)
            : ["Provides concrete examples and structured trade-offs"],
        timeboxMinutes: 15,
        difficulty: "mid",
      }),
    );
    currentPrompt = null;
    currentAnchors = [];
  };

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;

    if (trimmed.startsWith("## ")) {
      flushCurrent();
      currentCompetency = trimmed.slice(3).trim() || "General Competency";
      continue;
    }

    if (trimmed.startsWith("### ") || /^Q:\s*/i.test(trimmed)) {
      flushCurrent();
      currentPrompt = trimmed
        .replace(/^###\s+/, "")
        .replace(/^Q:\s*/i, "")
        .trim();
      continue;
    }

    if (/^[-*]\s+/.test(trimmed)) {
      const bulletText = trimmed.replace(/^[-*]\s+/, "").trim();
      if (currentPrompt) {
        currentAnchors.push(bulletText);
      } else {
        currentPrompt = bulletText;
      }
      continue;
    }

    if (!currentPrompt && !trimmed.startsWith("#")) {
      currentPrompt = trimmed;
    } else if (currentPrompt) {
      diagnostics.push({
        severity: "info",
        code: "MARKDOWN_LINE_IGNORED",
        message: `Ignored non-bullet trailing markdown line ${i + 1}.`,
        lineNumber: i + 1,
      });
    }
  }

  flushCurrent();

  if (items.length === 0) {
    throw new DomainError(
      "INVALID_IMPORT_PACK",
      "No valid interview questions could be normalized from Markdown content.",
      400,
    );
  }

  return items;
}

export function parseAndNormalizeImportPack(
  format: ImportFormat,
  rawContent: string | undefined,
  preset: TemplatePreset,
): ParsedImportPack {
  const diagnostics: ValidationDiagnostic[] = [];
  const trimmed = rawContent?.trim() ?? "";

  if (!trimmed) {
    if (preset === "custom") {
      throw new DomainError(
        "IMPORT_CONTENT_REQUIRED",
        "Provide importContent or select a built-in interactive template preset.",
        400,
      );
    }

    const presetItems = PRESET_TEMPLATES[preset].map((item) => ({
      ...item,
      rubricAnchors: [...item.rubricAnchors],
    }));
    const serializedPreset = JSON.stringify(presetItems);
    diagnostics.push({
      severity: "info",
      code: "PRESET_APPLIED",
      message: `Hydrated ${presetItems.length} interactive rubric items from preset '${preset}'.`,
    });

    return {
      items: presetItems,
      diagnostics,
      rawByteLength: Buffer.byteLength(serializedPreset, "utf8"),
      sourceContentSha256: computeSha256Hex(serializedPreset),
    };
  }

  let items: NormalizedTemplateItem[];
  if (format === "csv") {
    items = parseCsvPack(trimmed, diagnostics);
  } else if (format === "json") {
    items = parseJsonPack(trimmed, diagnostics);
  } else {
    items = parseMarkdownPack(trimmed, diagnostics);
  }

  if (items.length > 100) {
    diagnostics.push({
      severity: "warning",
      code: "ITEMS_TRUNCATED",
      message: `Truncated normalized pack from ${items.length} to 100 items.`,
    });
    items = items.slice(0, 100);
  }

  return {
    items,
    diagnostics,
    rawByteLength: Buffer.byteLength(trimmed, "utf8"),
    sourceContentSha256: computeSha256Hex(trimmed),
  };
}

export function assertValidStageTransition(
  fromStage: OnboardingStage,
  toStage: OnboardingStage,
): void {
  const allowed = ALLOWED_STAGE_TRANSITIONS[fromStage];
  if (!allowed.includes(toStage)) {
    throw new DomainError(
      "INVALID_STAGE_TRANSITION",
      `Invalid progressive onboarding transition from '${fromStage}' to '${toStage}'.`,
      409,
      { fromStage, toStage, allowedTargets: [...allowed] },
    );
  }
}

export function computeProgressiveDisclosureState(
  stage: OnboardingStage,
  itemCount: number,
  hasWarnings: boolean,
): ProgressiveDisclosureState {
  switch (stage) {
    case "DRAFT":
      return {
        currentStepIndex: 0,
        completedSteps: [],
        revealedPanels: ["source_picker", "quick_preview"],
        nextRecommendedAction: hasWarnings
          ? "Review validation warnings before advancing to VALIDATED."
          : `Validate ${itemCount} normalized rubric item(s) to unlock import preview.`,
        completionPercent: 25,
      };
    case "VALIDATED":
      return {
        currentStepIndex: 1,
        completedSteps: ["DRAFT"],
        revealedPanels: ["source_picker", "quick_preview", "rubric_weights"],
        nextRecommendedAction:
          "Confirm competency weights and advance to IMPORTED.",
        completionPercent: 50,
      };
    case "IMPORTED":
      return {
        currentStepIndex: 2,
        completedSteps: ["DRAFT", "VALIDATED"],
        revealedPanels: [
          "source_picker",
          "quick_preview",
          "rubric_weights",
          "interactive_dry_run",
        ],
        nextRecommendedAction:
          "Run interactive dry-run check and publish template for live interviews.",
        completionPercent: 75,
      };
    case "PUBLISHED":
      return {
        currentStepIndex: 3,
        completedSteps: ["DRAFT", "VALIDATED", "IMPORTED", "PUBLISHED"],
        revealedPanels: [
          "source_picker",
          "quick_preview",
          "rubric_weights",
          "interactive_dry_run",
          "live_interview_launch",
        ],
        nextRecommendedAction:
          "Template is published and ready for live candidate sessions.",
        completionPercent: 100,
      };
  }
}

export function estimateLcpMetrics(
  itemCount: number,
  rawByteLength: number,
  revealedPanelCount: number,
  degraded: boolean,
): { estimatedLcpMs: number; withinLcpBudget: boolean } {
  if (degraded) {
    const degradedLcpMs = 340 + revealedPanelCount * 20;
    return {
      estimatedLcpMs: degradedLcpMs,
      withinLcpBudget: degradedLcpMs < LCP_BUDGET_MS,
    };
  }

  const baseShellMs = 310;
  const itemHydrationMs = itemCount * 14;
  const payloadParseMs = Math.min(280, Math.ceil(rawByteLength / 1024) * 18);
  const panelRenderMs = revealedPanelCount * 35;
  const estimatedLcpMs =
    baseShellMs + itemHydrationMs + payloadParseMs + panelRenderMs;

  return {
    estimatedLcpMs,
    withinLcpBudget: estimatedLcpMs < LCP_BUDGET_MS,
  };
}

function stageToExecutionStatus(
  stage: OnboardingStage,
  degraded: boolean,
): CoreExecutionStatus {
  if (degraded) return "DEGRADED";
  if (stage === "PUBLISHED") return "COMPLETED";
  if (stage === "DRAFT") return "PENDING";
  return "RUNNING";
}

export class ZeroFrictionImporterInteractiveTemplatesService {
  private readonly adapter: OnboardingTemplateRepositoryAdapter;
  private readonly circuitBreaker: TenantCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketLimiter;

  constructor(deps: OnboardingTemplateServiceDeps = {}) {
    this.adapter =
      deps.adapter ?? createOnboardingTemplateAdapter(deps.repository);
    this.circuitBreaker = deps.circuitBreaker ?? new TenantCircuitBreaker();
    this.rateLimiter = deps.rateLimiter ?? new TenantTokenBucketLimiter();
  }

  private enforceRateLimit(tenantId: string, cost = 1): number {
    const decision = this.rateLimiter.consume(tenantId, cost);
    if (!decision.allowed) {
      throw new DomainError(
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for zero-friction importer.",
        429,
        {
          retryAfterSeconds: decision.retryAfterSeconds,
          remaining: decision.remaining,
        },
      );
    }
    return decision.remaining;
  }

  async listOrGet(
    actor: ActorContext,
    query: GetOnboardingTemplateQuery,
  ): Promise<OnboardingTemplateListResult> {
    const rateLimitRemaining = this.enforceRateLimit(actor.tenantId, 1);

    try {
      if (query.id) {
        const found = await this.adapter.findById(actor.tenantId, query.id);
        if (!found) {
          throw new DomainError(
            "NOT_FOUND",
            `Onboarding template '${query.id}' was not found.`,
            404,
          );
        }
        const totalConsumedUnits = await this.adapter.getTotalConsumedUnits(
          actor.tenantId,
        );
        this.circuitBreaker.recordSuccess(actor.tenantId);
        return {
          items: [found],
          totalConsumedUnits,
          rateLimitRemaining,
        };
      }

      const [items, totalConsumedUnits] = await Promise.all([
        this.adapter.listByTenant(actor.tenantId, query.limit),
        this.adapter.getTotalConsumedUnits(actor.tenantId),
      ]);
      this.circuitBreaker.recordSuccess(actor.tenantId);
      return {
        items,
        totalConsumedUnits,
        rateLimitRemaining,
      };
    } catch (error: unknown) {
      if (!(error instanceof DomainError) || error.status >= 500) {
        this.circuitBreaker.recordFailure(actor.tenantId);
      }
      throw error;
    }
  }

  async createImportTemplate(
    actor: ActorContext,
    input: CreateOnboardingTemplateInput,
    idempotencyKeyHeader?: string | null,
  ): Promise<OnboardingTemplateOperationResult> {
    const rateLimitRemaining = this.enforceRateLimit(actor.tenantId, 2);
    const idempotencyKey =
      idempotencyKeyHeader?.trim() ||
      `f19-${computeSha256Hex({
        tenantId: actor.tenantId,
        templateName: input.templateName,
        preset: input.preset,
        sourceFormat: input.sourceFormat,
        importContent: input.importContent ?? "",
        initialStage: input.initialStage,
        simulateDegraded: input.simulateDegraded,
      }).slice(0, 32)}`;

    const existing = await this.adapter.findByIdempotencyKey(
      actor.tenantId,
      idempotencyKey,
    );
    if (existing) {
      const replayEvent = buildCloudEvent({
        source: EVENT_SOURCE,
        type: EVENT_TYPE,
        subject: existing.id,
        tenantId: actor.tenantId,
        auditChecksum: existing.audit_checksum,
        data: {
          action: "replayed",
          featureId: FEATURE_ID,
          stage: existing.payload_json.stage,
          version: existing.version,
          degradedFallback: existing.payload_json.degradedFallback,
        },
      });
      return {
        replayed: true,
        record: existing,
        event: replayEvent,
        rateLimitRemaining,
      };
    }

    const breakerOpen = this.circuitBreaker.isOpen(actor.tenantId);
    const degradedFallback = input.simulateDegraded || breakerOpen;
    const degradedReason = input.simulateDegraded
      ? "Simulated degraded fallback mode requested."
      : breakerOpen
        ? "Tenant circuit breaker open; serving minimal interactive fallback template."
        : null;

    let normalizedItems: NormalizedTemplateItem[];
    let diagnostics: ValidationDiagnostic[];
    let rawByteLength: number;
    let sourceContentSha256: string;

    if (degradedFallback) {
      normalizedItems = [{ ...DEGRADED_FALLBACK_ITEM }];
      diagnostics = [
        {
          severity: "warning",
          code: "DEGRADED_FALLBACK_ACTIVE",
          message:
            degradedReason ??
            "Serving minimal interactive starter template in degraded mode.",
        },
      ];
      const fallbackSerialized = JSON.stringify(normalizedItems);
      rawByteLength = Buffer.byteLength(fallbackSerialized, "utf8");
      sourceContentSha256 = computeSha256Hex(fallbackSerialized);
    } else {
      const parsed = parseAndNormalizeImportPack(
        input.sourceFormat,
        input.importContent,
        input.preset,
      );
      normalizedItems = parsed.items;
      diagnostics = parsed.diagnostics;
      rawByteLength = parsed.rawByteLength;
      sourceContentSha256 = parsed.sourceContentSha256;
    }

    const stage: OnboardingStage = degradedFallback
      ? "DRAFT"
      : input.initialStage;
    const hasWarnings = diagnostics.some((d) => d.severity === "warning");
    const progressiveDisclosure = computeProgressiveDisclosureState(
      stage,
      normalizedItems.length,
      hasWarnings,
    );
    const { estimatedLcpMs, withinLcpBudget } = estimateLcpMetrics(
      normalizedItems.length,
      rawByteLength,
      progressiveDisclosure.revealedPanels.length,
      degradedFallback,
    );
    const totalWeight = Number(
      normalizedItems.reduce((sum, item) => sum + item.weight, 0).toFixed(2),
    );

    const payload: OnboardingTemplatePayload = {
      featureId: FEATURE_ID,
      templateName: input.templateName,
      roleTitle: input.roleTitle,
      preset: input.preset,
      sourceFormat: input.sourceFormat,
      stage,
      normalizedItems,
      itemCount: normalizedItems.length,
      totalWeight,
      sourceContentSha256,
      diagnostics,
      progressiveDisclosure,
      estimatedLcpMs,
      withinLcpBudget,
      lcpBudgetMs: LCP_BUDGET_MS,
      degradedFallback,
      degradedReason,
    };

    const id = crypto.randomUUID();
    const auditChecksum = computeSha256Hex({
      id,
      tenantId: actor.tenantId,
      actorId: actor.actorId,
      idempotencyKey,
      payload,
    });
    const status = stageToExecutionStatus(stage, degradedFallback);

    try {
      const record = await this.adapter.insert({
        id,
        tenant_id: actor.tenantId,
        actor_id: actor.actorId,
        idempotency_key: idempotencyKey,
        status,
        payload_json: payload,
        audit_checksum: auditChecksum,
      });

      await this.adapter.recordUsage({
        tenant_id: actor.tenantId,
        actor_id: actor.actorId,
        feature_id: FEATURE_ID,
        resource_id: record.id,
        units_consumed: Math.max(1, normalizedItems.length),
        event_type: EVENT_TYPE,
        audit_checksum: auditChecksum,
      });

      if (!degradedFallback) {
        this.circuitBreaker.recordSuccess(actor.tenantId);
      }

      const event = buildCloudEvent({
        source: EVENT_SOURCE,
        type: EVENT_TYPE,
        subject: record.id,
        tenantId: actor.tenantId,
        auditChecksum,
        data: {
          action: "created",
          featureId: FEATURE_ID,
          stage: payload.stage,
          itemCount: payload.itemCount,
          estimatedLcpMs: payload.estimatedLcpMs,
          withinLcpBudget: payload.withinLcpBudget,
          degradedFallback: payload.degradedFallback,
        },
      });

      return {
        replayed: false,
        record,
        event,
        rateLimitRemaining,
      };
    } catch (error: unknown) {
      if (!(error instanceof DomainError) || error.status >= 500) {
        this.circuitBreaker.recordFailure(actor.tenantId);
      }
      throw error;
    }
  }

  async updateImportTemplate(
    actor: ActorContext,
    input: PatchOnboardingTemplateInput,
  ): Promise<OnboardingTemplateOperationResult> {
    const rateLimitRemaining = this.enforceRateLimit(actor.tenantId, 2);

    const existing = await this.adapter.findById(actor.tenantId, input.id);
    if (!existing) {
      throw new DomainError(
        "NOT_FOUND",
        `Onboarding template '${input.id}' was not found.`,
        404,
      );
    }

    if (existing.version !== input.expectedVersion) {
      throw new DomainError(
        "VERSION_CONFLICT",
        `Optimistic lock mismatch for '${input.id}': expected version ${input.expectedVersion}, found ${existing.version}.`,
        409,
        {
          id: input.id,
          expectedVersion: input.expectedVersion,
          currentVersion: existing.version,
        },
      );
    }

    const nextStage: OnboardingStage =
      input.targetStage ?? existing.payload_json.stage;
    assertValidStageTransition(existing.payload_json.stage, nextStage);

    const breakerOpen = this.circuitBreaker.isOpen(actor.tenantId);
    const degradedFallback = input.simulateDegraded || breakerOpen;
    const degradedReason = input.simulateDegraded
      ? "Simulated degraded fallback mode requested during update."
      : breakerOpen
        ? "Tenant circuit breaker open; preserving minimal interactive fallback state."
        : null;

    const sourceFormat = input.sourceFormat ?? existing.payload_json.sourceFormat;
    let normalizedItems = existing.payload_json.normalizedItems;
    let diagnostics = existing.payload_json.diagnostics;
    let sourceContentSha256 = existing.payload_json.sourceContentSha256;
    let rawByteLength = Buffer.byteLength(
      JSON.stringify(normalizedItems),
      "utf8",
    );

    if (degradedFallback) {
      normalizedItems = [
        existing.payload_json.normalizedItems[0] ?? { ...DEGRADED_FALLBACK_ITEM },
      ];
      diagnostics = [
        {
          severity: "warning",
          code: "DEGRADED_FALLBACK_ACTIVE",
          message:
            degradedReason ??
            "Running update in degraded minimal-template mode.",
        },
      ];
      const fallbackSerialized = JSON.stringify(normalizedItems);
      rawByteLength = Buffer.byteLength(fallbackSerialized, "utf8");
      sourceContentSha256 = computeSha256Hex(fallbackSerialized);
    } else if (input.importContent !== undefined) {
      const parsed = parseAndNormalizeImportPack(
        sourceFormat,
        input.importContent,
        existing.payload_json.preset,
      );
      normalizedItems = parsed.items;
      diagnostics = parsed.diagnostics;
      rawByteLength = parsed.rawByteLength;
      sourceContentSha256 = parsed.sourceContentSha256;
    }

    const hasWarnings = diagnostics.some((d) => d.severity === "warning");
    const progressiveDisclosure = computeProgressiveDisclosureState(
      nextStage,
      normalizedItems.length,
      hasWarnings,
    );
    const { estimatedLcpMs, withinLcpBudget } = estimateLcpMetrics(
      normalizedItems.length,
      rawByteLength,
      progressiveDisclosure.revealedPanels.length,
      degradedFallback,
    );
    const totalWeight = Number(
      normalizedItems.reduce((sum, item) => sum + item.weight, 0).toFixed(2),
    );

    const updatedPayload: OnboardingTemplatePayload = {
      ...existing.payload_json,
      templateName: input.templateName ?? existing.payload_json.templateName,
      roleTitle: input.roleTitle ?? existing.payload_json.roleTitle,
      sourceFormat,
      stage: nextStage,
      normalizedItems,
      itemCount: normalizedItems.length,
      totalWeight,
      sourceContentSha256,
      diagnostics,
      progressiveDisclosure,
      estimatedLcpMs,
      withinLcpBudget,
      lcpBudgetMs: LCP_BUDGET_MS,
      degradedFallback,
      degradedReason,
    };

    const auditChecksum = computeSha256Hex({
      id: existing.id,
      tenantId: actor.tenantId,
      actorId: actor.actorId,
      expectedVersion: input.expectedVersion,
      payload: updatedPayload,
    });
    const status = stageToExecutionStatus(nextStage, degradedFallback);

    try {
      const updated = await this.adapter.updateWithOptimisticLock({
        tenantId: actor.tenantId,
        id: existing.id,
        expectedVersion: input.expectedVersion,
        status,
        payload_json: updatedPayload,
        audit_checksum: auditChecksum,
      });

      if (!updated) {
        throw new DomainError(
          "VERSION_CONFLICT",
          `Concurrent modification detected for '${existing.id}' at expected version ${input.expectedVersion}.`,
          409,
          { id: existing.id, expectedVersion: input.expectedVersion },
        );
      }

      await this.adapter.recordUsage({
        tenant_id: actor.tenantId,
        actor_id: actor.actorId,
        feature_id: FEATURE_ID,
        resource_id: updated.id,
        units_consumed: 1,
        event_type: EVENT_TYPE,
        audit_checksum: auditChecksum,
      });

      if (!degradedFallback) {
        this.circuitBreaker.recordSuccess(actor.tenantId);
      }

      const event = buildCloudEvent({
        source: EVENT_SOURCE,
        type: EVENT_TYPE,
        subject: updated.id,
        tenantId: actor.tenantId,
        auditChecksum,
        data: {
          action: "updated",
          featureId: FEATURE_ID,
          previousStage: existing.payload_json.stage,
          stage: updatedPayload.stage,
          version: updated.version,
          estimatedLcpMs: updatedPayload.estimatedLcpMs,
          withinLcpBudget: updatedPayload.withinLcpBudget,
          degradedFallback: updatedPayload.degradedFallback,
        },
      });

      return {
        replayed: false,
        record: updated,
        event,
        rateLimitRemaining,
      };
    } catch (error: unknown) {
      if (!(error instanceof DomainError) || error.status >= 500) {
        this.circuitBreaker.recordFailure(actor.tenantId);
      }
      throw error;
    }
  }

  async deleteImportTemplate(
    actor: ActorContext,
    id: string,
  ): Promise<OnboardingTemplateDeleteResult> {
    const rateLimitRemaining = this.enforceRateLimit(actor.tenantId, 1);

    try {
      const deleted = await this.adapter.deleteById(actor.tenantId, id);
      if (!deleted) {
        throw new DomainError(
          "NOT_FOUND",
          `Onboarding template '${id}' was not found.`,
          404,
        );
      }

      const auditChecksum = computeSha256Hex({
        action: "deleted",
        id,
        tenantId: actor.tenantId,
        actorId: actor.actorId,
      });

      await this.adapter.recordUsage({
        tenant_id: actor.tenantId,
        actor_id: actor.actorId,
        feature_id: FEATURE_ID,
        resource_id: id,
        units_consumed: 1,
        event_type: EVENT_TYPE,
        audit_checksum: auditChecksum,
      });

      this.circuitBreaker.recordSuccess(actor.tenantId);

      const event = buildCloudEvent({
        source: EVENT_SOURCE,
        type: EVENT_TYPE,
        subject: id,
        tenantId: actor.tenantId,
        auditChecksum,
        data: {
          action: "deleted",
          featureId: FEATURE_ID,
          id,
        },
      });

      return {
        deleted: true,
        id,
        event,
        rateLimitRemaining,
      };
    } catch (error: unknown) {
      if (!(error instanceof DomainError) || error.status >= 500) {
        this.circuitBreaker.recordFailure(actor.tenantId);
      }
      throw error;
    }
  }
}

export function createOnboardingTemplateService(
  deps?: OnboardingTemplateServiceDeps,
): ZeroFrictionImporterInteractiveTemplatesService {
  return new ZeroFrictionImporterInteractiveTemplatesService(deps);
}
