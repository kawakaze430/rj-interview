import { computeSha256Hex } from "../../core/shared/production_kernel";
import type { CoreStateRepository } from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  PDF_EXPORT_FEATURE_ID,
  PDF_EXPORT_TABLE_NAME,
  PDF_RENDER_SLA_MS,
  PdfBrandingConfigSchema,
  type PdfArtifactManifest,
  type PdfAstNode,
  type PdfBrandingConfig,
  type PdfConformance,
  type PdfExportJobPayload,
  type PdfOrientation,
  type PdfPageSize,
  type PdfRenderMode,
  type PdfReportSection,
} from "./r01_deterministic_pdf_branded_report_export_schema";

const HTML_ESCAPE_MAP: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
  "`": "&#96;",
};

const VOID_HTML_TAGS = new Set(["meta", "img", "br", "hr", "link", "input"]);

export function escapeHtml(input: string): string {
  return input.replace(/[&<>"'`]/g, (ch) => HTML_ESCAPE_MAP[ch] ?? ch);
}

export function sanitizeHttpUrl(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function normalizeBrandingConfig(
  branding?: Partial<PdfBrandingConfig>,
): PdfBrandingConfig {
  const parsed = PdfBrandingConfigSchema.parse(branding ?? {});
  const safeLogoUrl = sanitizeHttpUrl(parsed.logoUrl);
  return {
    ...parsed,
    ...(safeLogoUrl ? { logoUrl: safeLogoUrl } : { logoUrl: undefined }),
  };
}

export function normalizeMetadata(
  metadata: Record<string, string> | undefined,
): Record<string, string> {
  if (!metadata) return {};
  const sortedEntries = Object.entries(metadata).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  const result: Record<string, string> = {};
  for (const [key, value] of sortedEntries) {
    result[key] = value;
  }
  return result;
}

function el(
  tag: string,
  attrs?: Record<string, string>,
  children?: PdfAstNode[],
): PdfAstNode {
  return {
    type: "element",
    tag,
    ...(attrs && Object.keys(attrs).length > 0 ? { attrs } : {}),
    ...(children && children.length > 0 ? { children } : {}),
  };
}

function textNode(text: string): PdfAstNode {
  return {
    type: "text",
    text,
  };
}

export interface DeterministicRenderInput {
  templateId: string;
  reportTitle: string;
  candidateRef?: string;
  sessionId?: string;
  locale: string;
  pageSize: PdfPageSize;
  orientation: PdfOrientation;
  conformance: PdfConformance;
  branding: PdfBrandingConfig;
  sections: PdfReportSection[];
  metadata: Record<string, string>;
  renderMode: PdfRenderMode;
  degradedReason: string | null;
}

export function buildDeterministicReportAst(
  input: DeterministicRenderInput,
): PdfAstNode {
  const safeLogoUrl = sanitizeHttpUrl(input.branding.logoUrl);
  const pageRule = `@page { size: ${input.pageSize} ${input.orientation}; margin: 18mm; }`;
  const styleText = [
    pageRule,
    `body { font-family: system-ui, -apple-system, sans-serif; color: ${input.branding.accentColorHex}; margin: 0; padding: 0; }`,
    `.report-header { border-bottom: 2px solid ${input.branding.primaryColorHex}; padding-bottom: 12px; margin-bottom: 20px; }`,
    `.report-title { color: ${input.branding.primaryColorHex}; font-size: 20px; margin: 4px 0; }`,
    `.report-section { margin-bottom: 16px; page-break-inside: avoid; }`,
    `.report-footer { border-top: 1px solid #CBD5E1; margin-top: 24px; padding-top: 8px; font-size: 11px; }`,
  ].join(" ");

  const headerChildren: PdfAstNode[] = [];
  if (safeLogoUrl) {
    headerChildren.push(
      el("img", {
        alt: `${input.branding.organizationName} logo`,
        class: "brand-logo",
        src: safeLogoUrl,
      }),
    );
  }
  headerChildren.push(
    el("div", { class: "brand-org" }, [
      textNode(input.branding.organizationName),
    ]),
    el("div", { class: "header-banner" }, [textNode(input.branding.headerText)]),
    el("h1", { class: "report-title" }, [textNode(input.reportTitle)]),
  );

  const metaItems: PdfAstNode[] = [
    el("li", { "data-meta-key": "templateId" }, [
      textNode(`Template: ${input.templateId}`),
    ]),
    el("li", { "data-meta-key": "conformance" }, [
      textNode(`Conformance: ${input.conformance}`),
    ]),
    el("li", { "data-meta-key": "renderMode" }, [
      textNode(`Mode: ${input.renderMode}`),
    ]),
  ];
  if (input.candidateRef) {
    metaItems.push(
      el("li", { "data-meta-key": "candidateRef" }, [
        textNode(`Candidate: ${input.candidateRef}`),
      ]),
    );
  }
  if (input.sessionId) {
    metaItems.push(
      el("li", { "data-meta-key": "sessionId" }, [
        textNode(`Session: ${input.sessionId}`),
      ]),
    );
  }
  const sortedMetaEntries = Object.entries(input.metadata).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  for (const [k, v] of sortedMetaEntries) {
    metaItems.push(
      el("li", { "data-meta-key": k }, [textNode(`${k}: ${v}`)]),
    );
  }

  const sectionNodes: PdfAstNode[] = input.sections.map((section) => {
    const children: PdfAstNode[] = [
      el("h2", { class: "section-heading" }, [textNode(section.heading)]),
      el("p", { class: "section-body" }, [textNode(section.body)]),
    ];
    if (section.metrics.length > 0) {
      const metricRows = section.metrics.map((metric) =>
        el("tr", undefined, [
          el("th", { scope: "row" }, [textNode(metric.label)]),
          el("td", undefined, [textNode(metric.value)]),
        ]),
      );
      children.push(
        el("table", { class: "section-metrics" }, [
          el("tbody", undefined, metricRows),
        ]),
      );
    }
    return el(
      "section",
      { class: "report-section", "data-section-id": section.id },
      children,
    );
  });

  const footerChildren: PdfAstNode[] = [
    el("span", { class: "footer-text" }, [textNode(input.branding.footerText)]),
  ];
  if (input.branding.showPageNumbers) {
    footerChildren.push(
      el("span", { class: "footer-pages" }, [textNode("Page 1 of N")]),
    );
  }
  if (input.branding.watermarkText) {
    footerChildren.push(
      el("span", { class: "footer-watermark" }, [
        textNode(input.branding.watermarkText),
      ]),
    );
  }

  const bodyChildren: PdfAstNode[] = [
    el("header", { class: "report-header" }, headerChildren),
    el("ul", { class: "report-metadata" }, metaItems),
    el("main", { class: "report-body" }, sectionNodes),
    el("footer", { class: "report-footer" }, footerChildren),
  ];

  return el("html", { lang: input.locale }, [
    el("head", undefined, [
      el("meta", { charset: "utf-8" }),
      el("meta", { content: input.conformance, name: "pdf-conformance" }),
      el("meta", { content: input.templateId, name: "report-template-id" }),
      el("title", undefined, [textNode(input.reportTitle)]),
      el("style", undefined, [textNode(styleText)]),
    ]),
    el("body", { "data-render-mode": input.renderMode }, bodyChildren),
  ]);
}

function serializeAstNode(node: PdfAstNode): string {
  if (node.type === "text") {
    return escapeHtml(node.text ?? "");
  }
  const tag = (node.tag ?? "div").toLowerCase();
  const attrPairs = node.attrs
    ? Object.keys(node.attrs)
        .sort()
        .map((key) => `${escapeHtml(key)}="${escapeHtml(node.attrs![key])}"`)
    : [];
  const openTag =
    attrPairs.length > 0 ? `<${tag} ${attrPairs.join(" ")}>` : `<${tag}>`;

  if (VOID_HTML_TAGS.has(tag)) {
    return openTag;
  }

  const inner = (node.children ?? []).map(serializeAstNode).join("");
  return `${openTag}${inner}</${tag}>`;
}

export function serializeAstToHtml(root: PdfAstNode): string {
  return `<!DOCTYPE html>${serializeAstNode(root)}`;
}

function estimatePageCount(sections: PdfReportSection[]): number {
  const totalChars = sections.reduce(
    (sum, s) => sum + s.heading.length + s.body.length + s.metrics.length * 40,
    0,
  );
  return Math.max(1, Math.ceil((totalChars + 400) / 2800));
}

export function renderDeterministicBrandedReport(
  input: DeterministicRenderInput,
): PdfExportJobPayload {
  const startedAt = performance.now();
  const normalizedBranding = normalizeBrandingConfig(input.branding);
  const normalizedMeta = normalizeMetadata(input.metadata);

  const normalizedInput: DeterministicRenderInput = {
    ...input,
    branding: normalizedBranding,
    metadata: normalizedMeta,
  };

  const documentAst = buildDeterministicReportAst(normalizedInput);
  const serializedHtml = serializeAstToHtml(documentAst);
  const htmlSha256 = computeSha256Hex(serializedHtml);
  const astSha256 = computeSha256Hex(documentAst);
  const estimatedPageCount = estimatePageCount(normalizedInput.sections);
  const byteLength = Buffer.byteLength(serializedHtml, "utf8");

  const headerMetadata = {
    organizationName: normalizedBranding.organizationName,
    headerText: normalizedBranding.headerText,
    primaryColorHex: normalizedBranding.primaryColorHex,
    accentColorHex: normalizedBranding.accentColorHex,
    ...(normalizedBranding.logoUrl
      ? { logoUrl: normalizedBranding.logoUrl }
      : {}),
  };

  const footerMetadata = {
    footerText: normalizedBranding.footerText,
    showPageNumbers: normalizedBranding.showPageNumbers,
    ...(normalizedBranding.watermarkText
      ? { watermarkText: normalizedBranding.watermarkText }
      : {}),
  };

  const manifestSha256 = computeSha256Hex({
    featureId: PDF_EXPORT_FEATURE_ID,
    templateId: normalizedInput.templateId,
    locale: normalizedInput.locale,
    conformance: normalizedInput.conformance,
    renderMode: normalizedInput.renderMode,
    pageSize: normalizedInput.pageSize,
    orientation: normalizedInput.orientation,
    estimatedPageCount,
    byteLength,
    htmlSha256,
    astSha256,
    headerMetadata,
    footerMetadata,
    metadata: normalizedMeta,
  });

  const manifest: PdfArtifactManifest = {
    conformance: normalizedInput.conformance,
    renderMode: normalizedInput.renderMode,
    pageSize: normalizedInput.pageSize,
    orientation: normalizedInput.orientation,
    estimatedPageCount,
    byteLength,
    htmlSha256,
    astSha256,
    manifestSha256,
    headerMetadata,
    footerMetadata,
  };

  const renderLatencyMs = Number(
    Math.max(0, performance.now() - startedAt).toFixed(3),
  );
  const withinRenderSla = renderLatencyMs < PDF_RENDER_SLA_MS;

  return {
    featureId: PDF_EXPORT_FEATURE_ID,
    templateId: normalizedInput.templateId,
    reportTitle: normalizedInput.reportTitle,
    ...(normalizedInput.candidateRef
      ? { candidateRef: normalizedInput.candidateRef }
      : {}),
    ...(normalizedInput.sessionId
      ? { sessionId: normalizedInput.sessionId }
      : {}),
    locale: normalizedInput.locale,
    pageSize: normalizedInput.pageSize,
    orientation: normalizedInput.orientation,
    conformance: normalizedInput.conformance,
    branding: normalizedBranding,
    sections: normalizedInput.sections,
    metadata: normalizedMeta,
    renderMode: normalizedInput.renderMode,
    degradedReason: normalizedInput.degradedReason,
    renderLatencyMs,
    withinRenderSla,
    slaTargetMs: PDF_RENDER_SLA_MS,
    manifest,
    serializedHtml,
    documentAst,
  };
}

export function createLivePdfExportRepository(): CoreStateRepository<PdfExportJobPayload> {
  return createSupabaseStateRepository<PdfExportJobPayload>(
    PDF_EXPORT_TABLE_NAME,
  );
}
