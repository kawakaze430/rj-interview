import { z } from "zod";

export const OCR_INGESTION_FEATURE_ID = "R04-F30" as const;
export const OCR_INGESTION_EVENT_TYPE =
  "com.vitatalent.r04.r34_neural_ocr_r43_attachment_ingestion.v1" as const;
export const OCR_INGESTION_TABLE_NAME =
  "rj_interview_ocr_extraction_jobs_f30" as const;
export const OCR_INGESTION_EVENT_SOURCE =
  "urn:vitatalent:r04:ingest:ocr:f30" as const;
export const OCR_CPU_FAST_PATH_SLA_MS_PER_PAGE = 180 as const;

export const OcrEngineSchema = z.enum([
  "tesseract_cpu",
  "surya",
  "paddle",
  "minicpm_v",
  "plain_text_fallback",
]);
export type OcrEngine = z.infer<typeof OcrEngineSchema>;

export const PreferredOcrEngineSchema = z.enum([
  "tesseract_cpu",
  "surya",
  "paddle",
  "minicpm_v",
]);
export type PreferredOcrEngine = z.infer<typeof PreferredOcrEngineSchema>;

export const OcrAttachmentMimeTypeSchema = z.enum([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/tiff",
  "image/webp",
  "text/plain",
]);
export type OcrAttachmentMimeType = z.infer<typeof OcrAttachmentMimeTypeSchema>;

export const OcrLayoutComplexitySchema = z.enum([
  "simple",
  "mixed",
  "complex",
]);
export type OcrLayoutComplexity = z.infer<typeof OcrLayoutComplexitySchema>;

export const OcrJobStatusSchema = z.enum([
  "PENDING",
  "RUNNING",
  "COMPLETED",
  "DEGRADED",
  "FAILED",
]);
export type OcrJobStatus = z.infer<typeof OcrJobStatusSchema>;

export const OcrWordBoundingBoxSchema = z.object({
  text: z.string().min(1),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().min(0).max(1),
  height: z.number().min(0).max(1),
  confidence: z.number().min(0).max(1),
  page: z.number().int().min(1),
});
export type OcrWordBoundingBox = z.infer<typeof OcrWordBoundingBoxSchema>;

export const OcrTableInputSchema = z.object({
  headers: z.array(z.string().min(1)).min(1),
  rows: z.array(z.array(z.string())),
  page: z.number().int().min(1).optional(),
});
export type OcrTableInput = z.infer<typeof OcrTableInputSchema>;

export const CreateOcrIngestionInputSchema = z.object({
  attachmentName: z.string().trim().min(1).max(255),
  mimeType: OcrAttachmentMimeTypeSchema.default("application/pdf"),
  pageCount: z.number().int().min(1).max(500).default(1),
  rawText: z.string().min(1).max(200_000),
  estimatedConfidence: z.number().min(0).max(1).optional(),
  layoutComplexity: OcrLayoutComplexitySchema.default("simple"),
  preferredEngine: PreferredOcrEngineSchema.optional(),
  hasTables: z.boolean().default(false),
  tables: z.array(OcrTableInputSchema).max(50).optional(),
  candidateId: z.string().trim().min(1).max(128).optional(),
  interviewId: z.string().trim().min(1).max(128).optional(),
  simulateDegraded: z.boolean().default(false),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type CreateOcrIngestionInput = z.infer<
  typeof CreateOcrIngestionInputSchema
>;

export const UpdateOcrIngestionInputSchema = z.object({
  id: z.string().trim().min(1).max(128),
  expectedVersion: z.number().int().min(1),
  status: OcrJobStatusSchema.optional(),
  rawText: z.string().min(1).max(200_000).optional(),
  estimatedConfidence: z.number().min(0).max(1).optional(),
  layoutComplexity: OcrLayoutComplexitySchema.optional(),
  preferredEngine: PreferredOcrEngineSchema.optional(),
  hasTables: z.boolean().optional(),
  tables: z.array(OcrTableInputSchema).max(50).optional(),
  reviewNotes: z.string().max(2_000).optional(),
  simulateDegraded: z.boolean().optional(),
});
export type UpdateOcrIngestionInput = z.infer<
  typeof UpdateOcrIngestionInputSchema
>;

export const QueryOcrIngestionSchema = z.object({
  id: z.string().trim().min(1).max(128).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type QueryOcrIngestionInput = z.infer<typeof QueryOcrIngestionSchema>;

export const DeleteOcrIngestionSchema = z.object({
  id: z.string().trim().min(1).max(128),
});
export type DeleteOcrIngestionInput = z.infer<typeof DeleteOcrIngestionSchema>;

export interface OcrExtractionPayload {
  featureId: typeof OCR_INGESTION_FEATURE_ID;
  attachmentName: string;
  mimeType: OcrAttachmentMimeType;
  contentSha256: string;
  pageCount: number;
  layoutComplexity: OcrLayoutComplexity;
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
  candidateId: string | null;
  interviewId: string | null;
  reviewNotes: string | null;
  metadata: Record<string, unknown>;
}
