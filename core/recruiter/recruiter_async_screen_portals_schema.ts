import { z } from "zod";

export const AsyncPortalStatusSchema = z.enum([
  "ACTIVE",
  "PAUSED",
  "CLOSED",
  "RETRY_QUEUED",
]);

export type AsyncPortalStatus = z.infer<typeof AsyncPortalStatusSchema>;

const HttpsUrlSchema = z
  .string()
  .trim()
  .url({ message: "targetWebhookUrl must be a valid URL." })
  .refine(
    (value) => {
      try {
        return new URL(value).protocol === "https:";
      } catch {
        return false;
      }
    },
    { message: "targetWebhookUrl must use the https:// scheme." },
  );

export const CreateAsyncPortalSchema = z.strictObject({
  schemaVersion: z.literal(1).optional(),
  portalTitle: z
    .string()
    .trim()
    .min(1, "portalTitle is required.")
    .max(200, "portalTitle must be at most 200 characters."),
  jobReqId: z
    .string()
    .trim()
    .min(1, "jobReqId is required.")
    .max(128, "jobReqId must be at most 128 characters."),
  targetWebhookUrl: HttpsUrlSchema.optional(),
  questionPrompts: z
    .array(
      z
        .string()
        .trim()
        .min(1, "Each question prompt must be non-empty.")
        .max(1000, "Each question prompt must be at most 1000 characters."),
    )
    .min(1, "At least 1 question prompt is required.")
    .max(20, "At most 20 question prompts are allowed."),
  maxRetries: z.number().int().min(0).max(5).default(3),
  deadlineHours: z.number().int().min(1).max(720).default(72),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateAsyncPortalSchema = z.strictObject({
  schemaVersion: z.literal(1).optional(),
  id: z.string().uuid("id must be a valid UUID."),
  expectedVersion: z
    .number()
    .int("expectedVersion must be an integer.")
    .positive("expectedVersion must be a positive integer."),
  portalStatus: AsyncPortalStatusSchema.optional(),
  reviewerNotes: z
    .string()
    .trim()
    .max(4000, "reviewerNotes must be at most 4000 characters.")
    .optional(),
  triggerRetry: z.boolean().optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteAsyncPortalSchema = z.strictObject({
  id: z.string().uuid("id must be a valid UUID."),
});

export type CreateAsyncPortalInput = z.infer<typeof CreateAsyncPortalSchema>;
export type UpdateAsyncPortalInput = z.infer<typeof UpdateAsyncPortalSchema>;
export type DeleteAsyncPortalInput = z.infer<typeof DeleteAsyncPortalSchema>;

export type WebhookDeliveryAttemptStatus =
  | "SCHEDULED"
  | "DELIVERED"
  | "FAILED"
  | "DEGRADED_FALLBACK"
  | "SKIPPED";

export interface WebhookDeliveryAttempt {
  attemptNumber: number;
  scheduledDelayMs: number;
  scheduledAt: string;
  status: WebhookDeliveryAttemptStatus;
  httpStatus?: number;
  signatureIncluded: boolean;
  signatureSha256Prefix?: string;
  errorReason?: string;
}

export interface AsyncPortalDeliveryEnvelope {
  specversion: "1.0";
  eventType: string;
  source: string;
  subject: string;
  datacontenttype: "application/json";
  issuedAt: string;
  payloadSha256: string;
  hmacSigned: boolean;
  hmacSignature?: string;
}

export interface AsyncPortalPayload {
  portalTitle: string;
  jobReqId: string;
  portalStatus: AsyncPortalStatus;
  portalTokenSha256: string;
  questionPrompts: string[];
  questionCount: number;
  deadlineHours: number;
  expiresAt: string;
  maxRetries: number;
  targetWebhookUrl: string | null;
  reviewerNotes: string | null;
  deliveryEnvelope: AsyncPortalDeliveryEnvelope;
  deliveryAttempts: WebhookDeliveryAttempt[];
  retryCount: number;
  degradedMode: boolean;
  fallbackReason: string | null;
}
