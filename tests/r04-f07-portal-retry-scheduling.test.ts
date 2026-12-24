import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAsyncPortalPayload, computeJitteredBackoffMs, updateAsyncPortalPayload,
} from "../core/recruiter/recruiter_async_screen_portals_adapter";

const portal = { portalTitle: "Synthetic screen", jobReqId: "fixture", questionPrompts: ["What did you build?"],
  maxRetries: 3, deadlineHours: 1 };
const retry = { id: "ff85c9d8-d4a1-444c-8fcf-65175007a221", expectedVersion: 1, triggerRetry: true };

test("retry timing is stable per portal but spreads a batch", () => {
  const ids = Array.from({ length: 40 }, (_, i) => `portal-${i}`);
  for (const tryNumber of [1, 30]) {
    const delays = ids.map(id => computeJitteredBackoffMs(tryNumber, 500, id));
    assert.deepEqual(delays, ids.map(id => computeJitteredBackoffMs(tryNumber, 500, id)));
    assert.ok(new Set(delays).size > 25);
    assert.ok(delays.every(delay => delay > 0 && delay <= 60_000));
  }
  assert.ok(Number.isSafeInteger(computeJitteredBackoffMs(Infinity, NaN)));
});

test("a manual retry is scheduled after previous attempts", () => {
  const built = buildAsyncPortalPayload({ ...portal, targetWebhookUrl: "https://fixture.example.test/hook" }, false);
  const last = built.deliveryAttempts.at(-1)!;
  const updated = updateAsyncPortalPayload(built, retry, false);
  const next = updated.deliveryAttempts.at(-1)!;
  assert.equal(next.attemptNumber, last.attemptNumber + 1);
  assert.ok(Date.parse(next.scheduledAt) >= Date.parse(last.scheduledAt) + next.scheduledDelayMs);
  assert.equal(next.status, "SCHEDULED");
  assert.equal(updated.portalStatus, "RETRY_QUEUED");
  assert.equal(built.deliveryAttempts.length, 3);
});

test("a missing destination records a skipped retry, not queued delivery", () => {
  const built = buildAsyncPortalPayload(portal, false);
  const result = updateAsyncPortalPayload(built, retry, true);
  assert.equal(result.portalStatus, "ACTIVE");
  assert.equal(result.deliveryAttempts[0]?.status, "SKIPPED");
  assert.equal(result.deliveryAttempts[0]?.scheduledDelayMs, 0);
});
