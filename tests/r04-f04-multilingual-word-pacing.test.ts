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
