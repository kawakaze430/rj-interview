import crypto from "node:crypto";
import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  EMAIL_ENQUEUE_SLA_MS,
  EMAIL_TABLE_NAME,
  type CreateEmailDispatchParsed,
  type EmailDeliveryPayload,
} from "./r25_branded_email_edge_inbound_reply_pipe_schema";

export function createEmailDeliverySupabaseRepository(): CoreStateRepository<EmailDeliveryPayload> {
  return createSupabaseStateRepository<EmailDeliveryPayload>(EMAIL_TABLE_NAME);
}

export function buildEmailDeliveryPayload(
  input: CreateEmailDispatchParsed,
  tenantId: string,
  degradedMode: boolean,
): EmailDeliveryPayload {
  const startedAt = performance.now();
  const recipientHashSha256 = crypto
    .createHash("sha256")
    .update(input.recipientEmail.toLowerCase(), "utf8")
    .digest("hex");

  const replyToThreadId =
    input.replyToThreadId && input.replyToThreadId.length > 0
      ? input.replyToThreadId
      : `thread_${computeSha256Hex({ tenantId, subject: input.subject, recipientHashSha256 }).slice(0, 16)}`;

  const signingSecret = process.env.EMAIL_DKIM_SIGNING_SECRET?.trim();
  const canonicalMessage = `${input.fromDomain}|${recipientHashSha256}|${input.subject}|${replyToThreadId}`;
  const signatureDigestHex =
    !degradedMode && signingSecret && signingSecret.length > 0
      ? crypto.createHmac("sha256", signingSecret).update(canonicalMessage, "utf8").digest("hex")
      : null;

  const enqueueLatencyMs = Number((performance.now() - startedAt).toFixed(3));

  return {
    direction: input.direction,
    fromDomain: input.fromDomain,
    recipientHashSha256,
    subject: input.subject,
    replyToThreadId,
    mtaStsEnforced: input.mtaStsEnforced,
    dkim: {
      algorithm: "HMAC-SHA256",
      selector: "rj2026",
      domain: input.fromDomain,
      signed: signatureDigestHex !== null,
      signatureDigestHex,
    },
    deliveryState: degradedMode ? "DEGRADED_FALLBACK" : "QUEUED",
    enqueueLatencyMs,
    withinEnqueueSla: enqueueLatencyMs < EMAIL_ENQUEUE_SLA_MS,
    degradedMode,
    reviewerNotes: null,
  };
}
