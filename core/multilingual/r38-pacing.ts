import type { CreateAccentPacingInput, SourceSpanGrounding } from "./multilingual_accent_pacing_analysis_schema";

export interface PacingEvidence {
  intelligibilityScore: number;
  confidence: number;
  sourceSpans: SourceSpanGrounding[];
}

const validFraction = (value: unknown, max: number): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max;

export function validatePacingEvidence(value: unknown, transcript: string): PacingEvidence {
  const result = value as Partial<PacingEvidence> | null;
  if (!result || !validFraction(result.intelligibilityScore, 100) ||
      !validFraction(result.confidence, 1) || !Array.isArray(result.sourceSpans) ||
      !result.sourceSpans.length || result.sourceSpans.length > 64) throw new Error("Invalid R38 score");
  const sourceSpans = result.sourceSpans.map(({ startOffset, endOffset, issueType, quote }) => {
    if (!Number.isSafeInteger(startOffset) || !Number.isSafeInteger(endOffset) ||
        startOffset < 0 || endOffset <= startOffset || endOffset > transcript.length ||
        typeof quote !== "string" || !quote.trim() || transcript.slice(startOffset, endOffset) !== quote ||
        !["filler_word", "run_on_clause", "hedging_phrase"].includes(issueType)) {
      throw new Error("Ungrounded R38 evidence");
    }
    return { startOffset, endOffset, issueType, quote };
  });
  return { intelligibilityScore: result.intelligibilityScore, confidence: result.confidence, sourceSpans };
}

export async function requestPacingEvidence(
  input: CreateAccentPacingInput,
  endpoint = process.env.RJ_R38_PACING_URL,
  token = process.env.RJ_R38_PACING_TOKEN,
  send: typeof fetch = fetch,
): Promise<PacingEvidence | undefined> {
  if (!endpoint && !token) return undefined;
  if (!endpoint || !token?.trim()) throw new Error("Incomplete R38 configuration");
  const url = new URL(endpoint);
  if (url.protocol !== "https:" || url.username || url.password || url.hash) throw new Error("Invalid R38 URL");
  const response = await send(url, {
    method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(400),
    headers: { "content-type": "application/json", authorization: "Bearer " + token },
    body: JSON.stringify({ schemaVersion: 1, task: "pacing", locale: input.locale,
      transcript: input.transcript, durationSeconds: input.durationSeconds }),
  });
  if (!response.ok || !response.body) throw new Error("R38 unavailable");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    length += part.value.length;
    if (length > 65536) {
      await reader.cancel();
      throw new Error("R38 response exceeded limit");
    }
    chunks.push(part.value);
  }
  return validatePacingEvidence(JSON.parse(Buffer.concat(chunks).toString("utf8")), input.transcript);
}
