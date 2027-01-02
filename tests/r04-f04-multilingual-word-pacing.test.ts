import assert from "node:assert/strict";
import test from "node:test";
import {
  analyzeMultilingualPacing,
  analyzeMultilingualPacingFallback,
} from "../core/multilingual/multilingual_accent_pacing_analysis_adapter";

const input = (locale: string, transcript: string) => ({
  sessionId: "synthetic-pacing",
  locale,
  transcript,
  durationSeconds: 60,
});

test("word pacing counts unspaced Japanese words in both paths", () => {
  const data = input("ja-JP", "今日は面接の練習をします。");
  const primary = analyzeMultilingualPacing(data);
  const fallback = analyzeMultilingualPacingFallback(data);
  assert.ok(primary.wordCount > 1);
  assert.equal(primary.wordCount, fallback.wordCount);
  assert.equal(primary.wordsPerMinute, primary.wordCount);
});

test("punctuation is not counted as a spoken word", () => {
  assert.equal(analyzeMultilingualPacing(input("en-US", "Hello ... world — again!")).wordCount, 3);
});

test("Hindi filler spans are whole expressions and preserve original UTF-16 offsets", () => {
  const text = "🙂 तो दोस्तों मैंने काम किया। मतलब यह पूरा हो गया।";
  const result = analyzeMultilingualPacing(input("hi-IN", text));
  const fillers = result.sourceSpans.filter(span => span.issueType === "filler_word");
  assert.deepEqual(fillers.map(span => span.quote), ["तो", "मतलब"]);
  for (const span of fillers) {
    assert.equal(text.slice(span.startOffset, span.endOffset), span.quote);
  }
  assert.deepEqual(result.localeTargetWpm, analyzeMultilingualPacingFallback(input("hi-IN", text)).localeTargetWpm);
});

test("CJK and Indic sentence punctuation do not join short clauses into one run-on", () => {
  for (const [locale, text] of [
    ["ja-JP", "今日は面接の練習をします。".repeat(10)],
    ["hi-IN", "आज मैंने तैयारी की और अभ्यास पूरा किया।".repeat(8)],
  ]) {
    const result = analyzeMultilingualPacing(input(locale, text));
    assert.ok(result.wordCount >= 30);
    assert.equal(result.sourceSpans.filter(span => span.issueType === "run_on_clause").length, 0);
  }
});

test("R38 blends grounded scores only and never forwards callback or session metadata", async () => {
  const { requestPacingEvidence } = await import("../core/multilingual/r38-pacing");
  const data = input("en-US", "I think we improved delivery.");
  const span = { startOffset: 0, endOffset: 7, quote: "I think", issueType: "hedging_phrase" };
  const load = (quote: string) => requestPacingEvidence(data, "https://r38.example/analyze", "fixture",
    async (_url, init) => {
      assert.equal(init?.redirect, "error");
      assert.doesNotMatch(String(init?.body), /sessionId|webhookUrl/);
      return Response.json({ intelligibilityScore: 0, confidence: 1, sourceSpans: [{ ...span, quote }] });
    });
  const evidence = await load(span.quote);
  const hybrid = analyzeMultilingualPacing(data, evidence);
  assert.ok(hybrid.intelligibilityScore < analyzeMultilingualPacing(data).intelligibilityScore);
  assert.ok(hybrid.sourceSpans.some(item => item.quote === span.quote));
  await assert.rejects(load("invented"), /Ungrounded/);
  await assert.rejects(requestPacingEvidence(data, "http://r38.example", "fixture"), /Invalid R38 URL/);
});
