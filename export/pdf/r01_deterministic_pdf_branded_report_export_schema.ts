import { z } from "zod";

export const PDF_EXPORT_FEATURE_ID = "R04-F24" as const;
export const PDF_EXPORT_EVENT_TYPE =
  "com.vitatalent.r04.r01_deterministic_pdf_branded_report_export.v1" as const;
export const PDF_EXPORT_TABLE_NAME =
  "rj_interview_document_export_jobs_f24" as const;
export const PDF_EXPORT_SOURCE =
  "/rj_interview/v2/r01-deterministic-pdf-branded-report-export" as const;
export const PDF_RENDER_SLA_MS = 900 as const;

export const PdfPageSizeSchema = z.enum(["A4", "LETTER", "LEGAL"]);
export const PdfOrientationSchema = z.enum(["portrait", "landscape"]);
export const PdfConformanceSchema = z.enum([
  "PDF/A-1b",
  "PDF/A-2b",
  "PDF/A-3b",
]);
export const PdfRenderModeSchema = z.enum([
  "pdf_a_deterministic",
  "html_fallback",
]);

export const PdfMetricItemSchema = z.object({
  label: z.string().trim().min(1).max(80),
  value: z.string().trim().min(1).max(120),
});

export const PdfReportSectionSchema = z.object({
  id: z.string().trim().min(1).max(64),
  heading: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(8000),
  metrics: z.array(PdfMetricItemSchema).max(20).optional().default([]),
});

export const PdfBrandingConfigSchema = z.object({
  organizationName: z.string().trim().min(1).max(120).default("VitaTalent"),
  logoUrl: z.string().trim().url().max(500).optional(),
  primaryColorHex: z
    .string()
    .trim()
    .regex(/^#[0-9A-Fa-f]{6}$/, "primaryColorHex must be a 6-digit hex color")
    .default("#1D4ED8"),
  accentColorHex: z
    .string()
    .trim()
    .regex(/^#[0-9A-Fa-f]{6}$/, "accentColorHex must be a 6-digit hex color")
    .default("#0F172A"),
  headerText: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .default("Confidential Candidate Evaluation Report"),
  footerText: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .default("Generated deterministically by RJ Interview"),
  showPageNumbers: z.boolean().default(true),
  watermarkText: z.string().trim().max(80).optional(),
});

export const CreatePdfExportJobInputSchema = z.object({
  templateId: z.string().trim().min(1).max(120),
  reportTitle: z.string().trim().min(1).max(200),
  candidateRef: z.string().trim().min(1).max(120).optional(),
  sessionId: z.string().trim().min(1).max(120).optional(),
  locale: z.string().trim().min(2).max(16).default("en-US"),
  pageSize: PdfPageSizeSchema.default("A4"),
  orientation: PdfOrientationSchema.default("portrait"),
  conformance: PdfConformanceSchema.default("PDF/A-2b"),
  branding: PdfBrandingConfigSchema.optional(),
  sections: z.array(PdfReportSectionSchema).min(1).max(50),
  metadata: z
    .record(z.string().min(1).max(64), z.string().max(256))
    .optional()
    .default({}),
  simulateDegraded: z.boolean().optional().default(false),
});

export const UpdatePdfExportJobInputSchema = z.object({
  id: z.string().trim().min(1).max(128),
  expectedVersion: z.number().int().min(1),
  reportTitle: z.string().trim().min(1).max(200).optional(),
  locale: z.string().trim().min(2).max(16).optional(),
  pageSize: PdfPageSizeSchema.optional(),
  orientation: PdfOrientationSchema.optional(),
  conformance: PdfConformanceSchema.optional(),
  branding: PdfBrandingConfigSchema.optional(),
  sections: z.array(PdfReportSectionSchema).min(1).max(50).optional(),
  metadata: z
    .record(z.string().min(1).max(64), z.string().max(256))
    .optional(),
  simulateDegraded: z.boolean().optional(),
});

export const GetPdfExportJobQuerySchema = z.object({
  id: z.string().trim().min(1).max(128).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
});

export const DeletePdfExportJobInputSchema = z.object({
  id: z.string().trim().min(1).max(128),
});

export type PdfPageSize = z.infer<typeof PdfPageSizeSchema>;
export type PdfOrientation = z.infer<typeof PdfOrientationSchema>;
export type PdfConformance = z.infer<typeof PdfConformanceSchema>;
export type PdfRenderMode = z.infer<typeof PdfRenderModeSchema>;
export type PdfMetricItem = z.infer<typeof PdfMetricItemSchema>;
export type PdfReportSection = z.infer<typeof PdfReportSectionSchema>;
export type PdfBrandingConfig = z.infer<typeof PdfBrandingConfigSchema>;
export type CreatePdfExportJobInput = z.infer<
  typeof CreatePdfExportJobInputSchema
>;
export type UpdatePdfExportJobInput = z.infer<
  typeof UpdatePdfExportJobInputSchema
>;
export type GetPdfExportJobQuery = z.infer<typeof GetPdfExportJobQuerySchema>;
export type DeletePdfExportJobInput = z.infer<
  typeof DeletePdfExportJobInputSchema
>;

export interface PdfAstNode {
  type: "element" | "text";
  tag?: string;
  attrs?: Record<string, string>;
  text?: string;
  children?: PdfAstNode[];
}

export interface PdfHeaderMetadata {
  organizationName: string;
  headerText: string;
  primaryColorHex: string;
  accentColorHex: string;
  logoUrl?: string;
}

export interface PdfFooterMetadata {
  footerText: string;
  showPageNumbers: boolean;
  watermarkText?: string;
}

export interface PdfArtifactManifest {
  conformance: PdfConformance;
  renderMode: PdfRenderMode;
  pageSize: PdfPageSize;
  orientation: PdfOrientation;
  estimatedPageCount: number;
  byteLength: number;
  htmlSha256: string;
  astSha256: string;
  manifestSha256: string;
  headerMetadata: PdfHeaderMetadata;
  footerMetadata: PdfFooterMetadata;
}

export interface PdfExportJobPayload {
  featureId: typeof PDF_EXPORT_FEATURE_ID;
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
  renderLatencyMs: number;
  withinRenderSla: boolean;
  slaTargetMs: typeof PDF_RENDER_SLA_MS;
  manifest: PdfArtifactManifest;
  serializedHtml: string;
  documentAst: PdfAstNode;
}
