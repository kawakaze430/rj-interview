import { z } from "zod";

export const PauseEventSchema = z
  .object({
    startMs: z.number().finite().nonnegative(),
    endMs: z.number().finite().positive(),
  })
  .refine((event) => event.endMs > event.startMs, {
    message: "endMs must be greater than startMs",
    path: ["endMs"],
  });

export const LocaleCodeSchema = z
  .string()
  .trim()
  .regex(
    /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})+$/,
    'locale must be a valid BCP-47 tag such as "en-US", "en-IN", "es-ES", "hi-IN", or "fr-FR"',
  );

export const HttpsWebhookUrlSchema = z
  .url({ message: "webhookUrl must be a valid URL" })
  .refine(
    (value) => {
      try {
        const url = new URL(value);
        return url.protocol === "https:" && !url.username && !url.password && !url.hash;
      } catch {
        return false;
      }
    },
    { message: "webhookUrl must use the https protocol" },
  );

export const CreateAccentPacingSchema = z.object({
  sessionId: z.string().trim().min(1).max(128),
  locale: LocaleCodeSchema,
  transcript: z.string().trim().min(10).max(50_000),
  durationSeconds: z.number().finite().positive().max(86_400),
  pauseEvents: z.array(PauseEventSchema).max(2_000).optional(),
  webhookUrl: HttpsWebhookUrlSchema.optional(),
  simulateDegraded: z.boolean().optional(),
}).refine((input) => input.pauseEvents?.every((pause) =>
  pause.endMs <= input.durationSeconds * 1000) ?? true, {
  path: ["pauseEvents"],
  message: "Each pause must be within the recording.",
});

export const UpdateAccentPacingSchema = z
  .object({
    id: z.uuid(),
    expectedVersion: z.number().int().positive(),
    transcript: z.string().trim().min(10).max(50_000).optional(),
    durationSeconds: z.number().finite().positive().max(86_400).optional(),
    reviewerCalibrationNote: z.string().trim().min(1).max(2_000).optional(),
  })
  .refine(
    (data) =>
      data.transcript !== undefined ||
      data.durationSeconds !== undefined ||
      data.reviewerCalibrationNote !== undefined,
    {
      message:
        "At least one of transcript, durationSeconds, or reviewerCalibrationNote must be provided.",
    },
  );

export const DeleteAccentPacingSchema = z.object({
  id: z.uuid(),
});

export type PauseEvent = z.infer<typeof PauseEventSchema>;
export type CreateAccentPacingInput = z.infer<typeof CreateAccentPacingSchema>;
export type UpdateAccentPacingInput = z.infer<typeof UpdateAccentPacingSchema>;
export type DeleteAccentPacingInput = z.infer<typeof DeleteAccentPacingSchema>;

export type PacingBand = "too_slow" | "optimal" | "too_fast";

export type SourceSpanIssueType =
  | "filler_word"
  | "run_on_clause"
  | "hedging_phrase";

export interface SourceSpanGrounding {
  startOffset: number;
  endOffset: number;
  quote: string;
  issueType: SourceSpanIssueType;
}

export interface WebhookSignatureMetadata {
  algorithm: "hmac-sha256";
  webhookUrl: string;
  signatureHex: string;
  signedAt: string;
}

export interface AccentPacingPayload {
  sessionId: string;
  locale: string;
  transcript: string;
  durationSeconds: number;
  pauseEvents: PauseEvent[];
  wordCount: number;
  wordsPerMinute: number;
  pacingBand: PacingBand;
  fillerWordCount: number;
  pauseRatio: number;
  intelligibilityScore: number;
  confidenceCalibration: number;
  sourceSpans: SourceSpanGrounding[];
  executionMode: "primary" | "fallback";
  latencyMs: number;
  localeTargetWpm: {
    min: number;
    max: number;
  };
  coachingRecommendations: string[];
  reviewerCalibrationNote?: string;
  webhookUrl?: string;
  webhookSignature?: WebhookSignatureMetadata;
}
