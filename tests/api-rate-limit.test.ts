import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, describe, it } from "node:test";

function importFreshRateLimiter() {
  const url = new URL(
    `../src/lib/api-rate-limit.ts?v=${randomUUID()}`,
    import.meta.url,
  );
  return import(url.href) as Promise<typeof import("../src/lib/api-rate-limit")>;
}

describe("checkRateLimit", () => {
  const originalDateNow = Date.now;

  afterEach(() => {
    Date.now = originalDateNow;
  });

  it("returns null for requests within the per-minute limit", async () => {
    const { checkRateLimit } = await importFreshRateLimiter();
    for (let i = 0; i < 59; i++) {
      assert.equal(checkRateLimit("client-1"), null);
    }
    assert.equal(checkRateLimit("client-1"), null);
  });

  it("returns a 429 Response when the limit (60/min) is exceeded", async () => {
    const { checkRateLimit } = await importFreshRateLimiter();
    for (let i = 0; i < 60; i++) {
      assert.equal(checkRateLimit("heavy-client"), null);
    }
    const blocked = checkRateLimit("heavy-client");
    assert.ok(blocked instanceof Response);
    assert.equal(blocked.status, 429);
  });

  it("includes Retry-After and X-RateLimit-* headers on 429 responses", async () => {
    const { checkRateLimit } = await importFreshRateLimiter();
    for (let i = 0; i < 60; i++) {
      checkRateLimit("hdr-client");
    }
    const blocked = checkRateLimit("hdr-client");
    assert.ok(blocked instanceof Response);
    assert.equal(blocked.status, 429);
    assert.equal(blocked.headers.get("X-RateLimit-Limit"), "60");
    assert.equal(blocked.headers.get("X-RateLimit-Remaining"), "0");
    const retryAfter = Number(blocked.headers.get("Retry-After"));
    assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 60);

    const body = (await blocked.json()) as {
      error?: { code?: string; message?: string };
    };
    assert.equal(body.error?.code, "RATE_LIMITED");
  });

  it("tracks different identifiers independently", async () => {
    const { checkRateLimit } = await importFreshRateLimiter();
    for (let i = 0; i < 60; i++) {
      checkRateLimit("client-a");
    }
    const blockedA = checkRateLimit("client-a");
    assert.ok(blockedA instanceof Response);
    assert.equal(blockedA.status, 429);

    assert.equal(checkRateLimit("client-b"), null);
  });

  it("resets the window after expiry so traffic is allowed again", async () => {
    const { checkRateLimit } = await importFreshRateLimiter();
    let now = 1_700_000_000_000;
    Date.now = () => now;

    for (let i = 0; i < 60; i++) {
      checkRateLimit("window-client");
    }
    assert.equal(checkRateLimit("window-client")?.status, 429);

    now += 61_000;
    assert.equal(checkRateLimit("window-client"), null);
  });
});
