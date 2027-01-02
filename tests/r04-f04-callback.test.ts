import assert from "node:assert/strict";
import test from "node:test";
import { computeHmacSha256Hex } from "../core/shared/production_kernel";
import { callbackTarget, deliverPacingRevision } from "../core/multilingual/pacing-callback";
import type { AccentPacingPayload } from "../core/multilingual/multilingual_accent_pacing_analysis_schema";

const webhookUrl = "https://example.test/pacing";
const secret = "x".repeat(32);
const config = { RJ_PACING_WEBHOOKS: JSON.stringify({ team: webhookUrl }), RJ_INTERVIEW_SIGNING_SECRET: secret };
const signedAt = "2026-12-01T12:00:00Z";
const summary = { sessionId: "session", locale: "en-US", wordsPerMinute: 112, pacingBand: "steady",
  intelligibilityScore: 90, confidenceCalibration: 0.9 };
const signatureHex = computeHmacSha256Hex({ ...summary, webhookUrl, signedAt }, secret);
const record = {
  tenant_id: "team", id: "report", version: 2,
  payload_json: { ...summary, webhookUrl, transcript: "private transcript",
    webhookSignature: { algorithm: "hmac-sha256", signatureHex, signedAt, webhookUrl } } as unknown as AccentPacingPayload,
};

test("delivery signs exact bytes, excludes transcripts and uses stable revision keys", async () => {
  const send: typeof fetch = async (destination, init) => {
    assert.equal(String(destination), webhookUrl);
    assert.equal(init?.redirect, "error");
    const raw = String(init?.body);
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("idempotency-key"), "report:2");
    assert.equal(headers.get("x-rj-signature"), "sha256=" + computeHmacSha256Hex(raw, secret));
    assert.doesNotMatch(raw, /private transcript|webhookUrl/);
    return new Response(null, { status: 204 });
  };
  assert.equal(await deliverPacingRevision(record, config, send), "delivered");
  await assert.rejects(deliverPacingRevision(record, config, async () => new Response(null, { status: 503 })),
    { code: "CALLBACK_UNAVAILABLE" });
});

test("foreign destinations and altered results fail before network access", async () => {
  assert.throws(() => callbackTarget("other", webhookUrl, config), { status: 403 });
  assert.throws(() => callbackTarget("team", webhookUrl + "/extra", config), { status: 403 });
  const changed = { ...record, payload_json: { ...record.payload_json, wordsPerMinute: 200 } };
  await assert.rejects(deliverPacingRevision(changed, config, async () => assert.fail()), { code: "CALLBACK_INVALID" });
});
