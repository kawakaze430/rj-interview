import assert from "node:assert/strict";
import test from "node:test";
import { DomainError } from "../core/shared/production_kernel";
import type { MockCoachExecutionResult } from "../core/ai/ai_mock_interview_coach_service";
import { streamMockCoachCreation } from "../core/ai/ai_mock_interview_coach_stream";

test("progress arrives before session creation settles", async () => {
  const pending = Promise.withResolvers<MockCoachExecutionResult>();
  const session = { replayed: true, record: { id: "example" } } as MockCoachExecutionResult;
  const response = streamMockCoachCreation(() => pending.promise);
  assert.match(response.headers.get("content-type") ?? "", /^text\/event-stream/);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const first = await reader.read();
  assert.equal(decoder.decode(first.value), 'event: progress\ndata: {"stage":"accepted","percent":0}\n\n');
  pending.resolve(session);
  const next = await reader.read();
  assert.match(decoder.decode(next.value), /^event: completed\n/);
  assert.match(decoder.decode(next.value), /"replayed":true/);
  assert.equal((await reader.read()).done, true);
});

test("rate limits include a retry delay and close without a completed event", async () => {
  const response = streamMockCoachCreation(async () => {
    throw new DomainError("RATE_LIMITED", "Try again later.", 429, { retryAfterSeconds: 4 });
  });
  const events = await response.text();
  assert.match(events, /event: error/);
  assert.match(events, /"status":429/);
  assert.match(events, /"retryAfterSeconds":4/);
  assert.doesNotMatch(events, /event: completed/);
});

test("unexpected failures do not expose internal error details", async () => {
  const events = await streamMockCoachCreation(async () => {
    throw new Error("private implementation detail");
  }).text();
  assert.match(events, /"status":500/);
  assert.doesNotMatch(events, /private implementation detail|event: completed/);
});

test("a late failure after the client cancels does not reject the response task", async () => {
  const pending = Promise.withResolvers<MockCoachExecutionResult>();
  const response = streamMockCoachCreation(() => pending.promise);
  await response.body!.cancel();
  pending.reject(new Error("late failure"));
  await new Promise<void>((resolve) => setImmediate(resolve));
});

test("SSE preserves the retryable storage failure code without leaking diagnostics", async () => {
  const response = streamMockCoachCreation(async () => {
    throw new DomainError("COACH_STORAGE_UNAVAILABLE", "private database diagnostics", 503);
  });
  const events = await response.text();
  assert.match(events, /"status":503/);
  assert.match(events, /"code":"COACH_STORAGE_UNAVAILABLE"/);
  assert.doesNotMatch(events, /private database diagnostics|event: completed/);
});
