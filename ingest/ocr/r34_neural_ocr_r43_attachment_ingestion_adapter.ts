import { computeSha256Hex } from "../../core/shared/production_kernel";
import {
  OCR_CPU_FAST_PATH_SLA_MS_PER_PAGE,
  type OcrEngine,
  type OcrLayoutComplexity,
  type OcrTableInput,
  type OcrWordBoundingBox,
  type PreferredOcrEngine,
} from "./r34_neural_ocr_r43_attachment_ingestion_schema";

const MAX_BOUNDING_BOXES = 500;

export interface EngineSelectionResult {
  engine: OcrEngine;
  reason: string;
  degraded: boolean;
}

export interface OcrExtractionResult {
  contentSha256: string;
  engine: OcrEngine;
  engineRoutingReason: string;
  degraded: boolean;
  extractedText: string;
  wordCount: number;
  averageConfidence: number;
  boundingBoxes: OcrWordBoundingBox[];
  markdownTables: string[];
  processingMs: number;
  msPerPage: number;
  withinCpuFastPathSla: boolean;
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Number(Math.min(1, Math.max(0, value)).toFixed(4));
}

function escapeMarkdownCell(cell: string): string {
  return cell.trim().replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function formatMarkdownTable(headers: string[], rows: string[][]): string {
  const columnCount = headers.length;
  const headerLine = `| ${headers.map(escapeMarkdownCell).join(" | ")} |`;
  const separatorLine = `| ${headers.map(() => "---").join(" | ")} |`;
  const bodyLines = rows.map((row) => {
    const normalized: string[] = [];
    for (let i = 0; i < columnCount; i += 1) {
      normalized.push(escapeMarkdownCell(row[i] ?? ""));
    }
    return `| ${normalized.join(" | ")} |`;
  });
  return [headerLine, separatorLine, ...bodyLines].join("\n");
}

/**
 * Estimates OCR text confidence heuristically when callers do not supply a pre-scored value.
 */
export function estimateTextConfidence(
  rawText: string,
  layoutComplexity: OcrLayoutComplexity,
): number {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) return 0;

  let alphanumericCount = 0;
  let noisyCharCount = 0;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i] ?? "";
    if (/[a-zA-Z0-9\s.,;:'"()\-/%$&@!?+]/.test(ch)) {
      alphanumericCount += 1;
    } else {
      noisyCharCount += 1;
    }
  }

  const cleanRatio = alphanumericCount / trimmed.length;
  const noisePenalty = (noisyCharCount / trimmed.length) * 0.35;
  const complexityPenalty =
    layoutComplexity === "complex"
      ? 0.14
      : layoutComplexity === "mixed"
        ? 0.06
        : 0;

  return clampUnit(0.96 - (1 - cleanRatio) * 0.25 - noisePenalty - complexityPenalty);
}

/**
 * Routes OCR extraction across CPU fast-path, medium neural engines, VLM fallback,
 * or degraded plain-text fallback when circuit breaker is open or degraded mode is requested.
 */
export function selectOcrEngine(input: {
  confidence: number;
  layoutComplexity: OcrLayoutComplexity;
  hasTables: boolean;
  preferredEngine?: PreferredOcrEngine;
  forceDegraded: boolean;
}): EngineSelectionResult {
  if (input.forceDegraded) {
    return {
      engine: "plain_text_fallback",
      reason: "degraded_mode_or_circuit_open",
      degraded: true,
    };
  }

  if (input.preferredEngine) {
    return {
      engine: input.preferredEngine,
      reason: "caller_preferred_engine",
      degraded: false,
    };
  }

  if (
    input.confidence >= 0.88 &&
    input.layoutComplexity === "simple" &&
    !input.hasTables
  ) {
    return {
      engine: "tesseract_cpu",
      reason: "high_confidence_simple_layout_fast_path",
      degraded: false,
    };
  }

  if (input.confidence >= 0.72 && input.layoutComplexity !== "complex") {
    return input.hasTables
      ? {
          engine: "surya",
          reason: "medium_confidence_tabular_layout",
          degraded: false,
        }
      : {
          engine: "paddle",
          reason: "medium_confidence_mixed_layout",
          degraded: false,
        };
  }

  return {
    engine: "minicpm_v",
    reason: "low_confidence_or_complex_layout_vlm",
    degraded: false,
  };
}

/**
 * Produces normalized [0..1] word bounding boxes distributed across pages.
 */
export function extractNormalizedBoundingBoxes(
  text: string,
  pageCount: number,
  baseConfidence: number,
): OcrWordBoundingBox[] {
  const safePages = Math.max(1, pageCount);
  const lines = text.split(/\r?\n/);
  const boxes: OcrWordBoundingBox[] = [];

  const nonEmptyLines = lines
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const totalLines = Math.max(1, nonEmptyLines.length);
  const linesPerPage = Math.max(1, Math.ceil(totalLines / safePages));

  for (let lineIdx = 0; lineIdx < nonEmptyLines.length; lineIdx += 1) {
    if (boxes.length >= MAX_BOUNDING_BOXES) break;

    const line = nonEmptyLines[lineIdx] ?? "";
    const words = line.split(/\s+/).filter((w) => w.length > 0);
    if (words.length === 0) continue;

    const page = Math.min(safePages, Math.floor(lineIdx / linesPerPage) + 1);
    const lineIndexOnPage = lineIdx % linesPerPage;
    const yStep = Math.min(0.08, 0.9 / Math.max(1, linesPerPage));
    const y = clampUnit(0.05 + lineIndexOnPage * yStep);
    const height = clampUnit(Math.max(0.015, yStep * 0.7));

    const totalChars = words.reduce((sum, word) => sum + word.length + 1, 0);
    let cursorX = 0.05;

    for (let wordIdx = 0; wordIdx < words.length; wordIdx += 1) {
      if (boxes.length >= MAX_BOUNDING_BOXES) break;
      const word = words[wordIdx] ?? "";
      const rawWidth = (word.length / Math.max(1, totalChars)) * 0.9;
      const width = clampUnit(Math.min(0.95 - cursorX, Math.max(0.01, rawWidth)));
      const x = clampUnit(cursorX);

      const jitter = ((lineIdx + wordIdx) % 5) * 0.005;
      const wordConfidence = clampUnit(baseConfidence - jitter);

      boxes.push({
        text: word,
        x,
        y,
        width,
        height,
        confidence: wordConfidence,
        page,
      });

      cursorX = Math.min(0.95, cursorX + width + 0.01);
    }
  }

  return boxes;
}

/**
 * Extracts explicit caller-provided tables and detects inline pipe-delimited tables
 * in raw OCR text, returning canonical GitHub-Flavored Markdown tables.
 */
export function extractMarkdownTables(
  rawText: string,
  tables?: OcrTableInput[],
): string[] {
  const markdownTables: string[] = [];

  if (tables && tables.length > 0) {
    for (const table of tables) {
      markdownTables.push(formatMarkdownTable(table.headers, table.rows));
    }
  }

  const lines = rawText.split(/\r?\n/);
  let currentBlock: string[][] = [];

  const flushBlock = (): void => {
    if (currentBlock.length >= 2) {
      const headers = currentBlock[0] ?? [];
      const rows = currentBlock.slice(1).filter((row) => {
        // Skip existing markdown separator lines like | --- | --- |
        return !row.every((cell) => /^:?-{2,}:?$/.test(cell.trim()));
      });
      if (headers.length >= 2 && rows.length >= 1) {
        markdownTables.push(formatMarkdownTable(headers, rows));
      }
    }
    currentBlock = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.includes("|")) {
      const stripped = trimmed.replace(/^\|/, "").replace(/\|$/, "");
      const cells = stripped.split("|").map((cell) => cell.trim());
      if (cells.length >= 2) {
        currentBlock.push(cells);
        continue;
      }
    }
    flushBlock();
  }
  flushBlock();

  return markdownTables;
}

/**
 * Executes OCR extraction pipeline with SHA-256 content fingerprinting, confidence-based
 * engine routing, bounding box normalization, Markdown table extraction, and SLA tracking.
 */
export function runOcrExtraction(input: {
  rawText: string;
  pageCount: number;
  estimatedConfidence?: number;
  layoutComplexity: OcrLayoutComplexity;
  hasTables: boolean;
  tables?: OcrTableInput[];
  preferredEngine?: PreferredOcrEngine;
  forceDegraded: boolean;
}): OcrExtractionResult {
  const startMs = performance.now();
  const normalizedText = input.rawText
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .trim();

  const contentSha256 = computeSha256Hex(normalizedText);
  const estimated =
    input.estimatedConfidence !== undefined
      ? clampUnit(input.estimatedConfidence)
      : estimateTextConfidence(normalizedText, input.layoutComplexity);

  const markdownTables = input.forceDegraded
    ? []
    : extractMarkdownTables(normalizedText, input.tables);
  const detectedTables =
    input.hasTables || markdownTables.length > 0;

  const selection = selectOcrEngine({
    confidence: estimated,
    layoutComplexity: input.layoutComplexity,
    hasTables: detectedTables,
    preferredEngine: input.preferredEngine,
    forceDegraded: input.forceDegraded,
  });

  const boundingBoxes = selection.degraded
    ? []
    : extractNormalizedBoundingBoxes(normalizedText, input.pageCount, estimated);

  const words = normalizedText
    .split(/\s+/)
    .filter((word) => word.length > 0);
  const averageConfidence =
    boundingBoxes.length > 0
      ? clampUnit(
          boundingBoxes.reduce((sum, box) => sum + box.confidence, 0) /
            boundingBoxes.length,
        )
      : selection.degraded
        ? clampUnit(Math.min(estimated, 0.5))
        : estimated;

  const processingMs = Number(Math.max(0.01, performance.now() - startMs).toFixed(3));
  const msPerPage = Number(
    (processingMs / Math.max(1, input.pageCount)).toFixed(3),
  );
  const withinCpuFastPathSla = msPerPage < OCR_CPU_FAST_PATH_SLA_MS_PER_PAGE;

  return {
    contentSha256,
    engine: selection.engine,
    engineRoutingReason: selection.reason,
    degraded: selection.degraded,
    extractedText: normalizedText,
    wordCount: words.length,
    averageConfidence,
    boundingBoxes,
    markdownTables,
    processingMs,
    msPerPage,
    withinCpuFastPathSla,
  };
}
