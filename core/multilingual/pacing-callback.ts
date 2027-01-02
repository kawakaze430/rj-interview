import { canonicalJson, computeHmacSha256Hex, DomainError, timingSafeEqualHex } from "../shared/production_kernel";
import type { AccentPacingPayload } from "./multilingual_accent_pacing_analysis_schema";

type Revision = { id: string; tenant_id: string; version: number; payload_json: AccentPacingPayload };
type Configuration = Record<string, string | undefined>;

export function callbackTarget(tenant: string, requested: unknown, config: Configuration = process.env) {
  if (requested === undefined) return;
  let destinations: unknown;
  try {
    destinations = JSON.parse(config.RJ_PACING_WEBHOOKS ?? "{}");
  } catch {
    throw new DomainError("CALLBACK_CONFIGURATION", "Callback configuration is unavailable.", 503);
  }
  if (typeof requested !== "string" || !destinations || typeof destinations !== "object" ||
      !Object.prototype.hasOwnProperty.call(destinations, tenant) ||
      (destinations as Record<string, unknown>)[tenant] !== requested) {
    throw new DomainError("CALLBACK_NOT_REGISTERED", "Use the workspace's registered receiver.", 403);
  }
  const url = new URL(requested);
  if (url.protocol !== "https:" || url.username || url.password || url.hash || url.search) {
    throw new DomainError("CALLBACK_CONFIGURATION", "Invalid receiver configuration.", 503);
  }
  const secret = config.RJ_INTERVIEW_SIGNING_SECRET?.trim();
  if (!secret || Buffer.byteLength(secret) < 32) {
    throw new DomainError("SIGNING_UNAVAILABLE", "Webhook signing is unavailable.", 503);
  }
  return { url, secret };
}

export async function deliverPacingRevision(
  record: Revision,
  config: Configuration = process.env,
  send: typeof fetch = fetch,
) {
  const data = record.payload_json;
  const target = callbackTarget(record.tenant_id, data.webhookUrl, config);
  if (!target) return "not_requested";
  const proof = data.webhookSignature;
  const { sessionId, locale, wordsPerMinute, pacingBand, intelligibilityScore, confidenceCalibration } = data;
  const summary = { sessionId, locale, wordsPerMinute, pacingBand, intelligibilityScore, confidenceCalibration };
  if (!proof || proof.webhookUrl !== data.webhookUrl || !timingSafeEqualHex(
    computeHmacSha256Hex({ ...summary, webhookUrl: data.webhookUrl, signedAt: proof.signedAt }, target.secret),
    proof.signatureHex,
  )) {
    throw new DomainError("CALLBACK_INVALID", "Cannot verify this result.", 409);
  }
  const id = record.id + ":" + record.version;
  const body = canonicalJson({ id, type: "com.vitatalent.r04.multilingual_accent_pacing_analysis.v1",
    version: record.version, signedAt: proof.signedAt, data: summary });
  const signature = computeHmacSha256Hex(body, target.secret);
  try {
    const response = await send(target.url, {
      method: "POST", body, redirect: "error", signal: AbortSignal.timeout(3000),
      headers: { "content-type": "application/json", "idempotency-key": id, "x-rj-signature": "sha256=" + signature },
    });
    await response.body?.cancel();
    if (response.ok) return "delivered";
  } catch {
    // Never return downstream response bodies or network details to callers.
  }
  throw new DomainError("CALLBACK_UNAVAILABLE", "Revision saved. Retry delivery with the same request key.", 503);
}
