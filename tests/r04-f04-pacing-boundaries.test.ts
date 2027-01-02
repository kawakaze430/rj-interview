import assert from "node:assert/strict";
import test from "node:test";
import { CreateAccentPacingSchema } from "../core/multilingual/multilingual_accent_pacing_analysis_schema";
import { analyzeMultilingualPacing, analyzeMultilingualPacingFallback } from "../core/multilingual/multilingual_accent_pacing_analysis_adapter";

const input = { sessionId: "recording", locale: "en-US", transcript: "I reduced response times by half.",
  durationSeconds: 8, webhookUrl: "https://example.test/callback" };

test("recordings reject out-of-range pauses and credential-bearing URLs", () => {
  assert.equal(CreateAccentPacingSchema.safeParse({ ...input,
    pauseEvents: [{ startMs: 20, endMs: 8001 }] }).success, false);
  assert.equal(CreateAccentPacingSchema.safeParse({ ...input,
    webhookUrl: "https://user@example.test/hook" }).success, false);
});

test("normal and degraded scoring both require keys for signed callbacks", () => {
  const saved = process.env.RJ_INTERVIEW_SIGNING_SECRET;
  try {
    for (const analyze of [analyzeMultilingualPacing, analyzeMultilingualPacingFallback]) {
      delete process.env.RJ_INTERVIEW_SIGNING_SECRET;
      assert.throws(() => analyze(input), { code: "SIGNING_UNAVAILABLE" });
      process.env.RJ_INTERVIEW_SIGNING_SECRET = "s".repeat(32);
      assert.match(analyze(input).webhookSignature?.signatureHex ?? "", /^[a-f0-9]{64}$/);
    }
  } finally {
    if (saved === undefined) delete process.env.RJ_INTERVIEW_SIGNING_SECRET;
    else process.env.RJ_INTERVIEW_SIGNING_SECRET = saved;
  }
});
