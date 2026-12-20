import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const EMAIL_FEATURE_ID = "R04-F26" as const;
export const EMAIL_EVENT_TYPE =
  "com.vitatalent.r04.r25_branded_email_edge_inbound_reply_pipe.v1" as const;
export const EMAIL_EVENT_SOURCE =
  "/api/v2/rj_interview/r25-branded-email-edge-inbound-reply-pipe" as const;
export const EMAIL_TABLE_NAME = "rj_interview_comms_delivery_log_f26" as const;
export const EMAIL_ENQUEUE_SLA_MS = 120;

export const EmailDirectionSchema = z.enum(["OUTBOUND", "INBOUND_REPLY"]);
export const DeliveryStateSchema = z.enum([
  "QUEUED",
  "DISPATCHED",
  "DELIVERED",
  "BOUNCED",
  "DEGRADED_FALLBACK",
]);

export const CreateEmailDispatchSchema = z.object({
  direction: EmailDirectionSchema.default("OUTBOUND"),
  fromDomain: z.string().trim().min(3).max(160),
  recipientEmail: z.string().trim().email(),
  subject: z.string().trim().min(1).max(240),
  bodyPreview: z.string().trim().min(1).max(4000),
  replyToThreadId: z.string().trim().max(128).optional(),
  mtaStsEnforced: z.boolean().default(true),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateEmailDispatchSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  deliveryState: DeliveryStateSchema.optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteEmailDispatchSchema = z.object({
  id: z.string().uuid(),
});

export type EmailDirection = z.infer<typeof EmailDirectionSchema>;
export type DeliveryState = z.infer<typeof DeliveryStateSchema>;
export type CreateEmailDispatchInput = z.input<typeof CreateEmailDispatchSchema>;
export type CreateEmailDispatchParsed = z.output<typeof CreateEmailDispatchSchema>;

export interface DkimSignatureMetadata {
  algorithm: "HMAC-SHA256";
  selector: string;
  domain: string;
  signed: boolean;
  signatureDigestHex: string | null;
}

export interface EmailDeliveryPayload {
  direction: EmailDirection;
  fromDomain: string;
  recipientHashSha256: string;
  subject: string;
  replyToThreadId: string;
  mtaStsEnforced: boolean;
  dkim: DkimSignatureMetadata;
  deliveryState: DeliveryState;
  enqueueLatencyMs: number;
  withinEnqueueSla: boolean;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type EmailDeliveryRow = CoreStateRow<EmailDeliveryPayload>;
