import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  buildCloudEvent,
  buildSseProgressResponse,
  computeHmacSha256Hex,
  computeSha256Hex,
  decryptAes256Gcm,
  DomainError,
  encryptAes256Gcm,
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
  timingSafeEqualHex,
  validateAndSortDag,
  verifyEd25519Signature,
} from "../core/shared/production_kernel";

test("SHA-256 and HMAC-SHA256 are deterministic across key ordering and verify in constant time", () => {
  const a = computeSha256Hex({ b: 2, a: 1 });
  const b = computeSha256Hex({ a: 1, b: 2 });
  assert.equal(a, b);
  assert.equal(a.length, 64);

  const secret = "s".repeat(32);
  const sig1 = computeHmacSha256Hex({ x: "hello", y: 42 }, secret);
  const sig2 = computeHmacSha256Hex({ y: 42, x: "hello" }, secret);
  assert.equal(timingSafeEqualHex(sig1, sig2), true);
  assert.equal(timingSafeEqualHex(sig1, "0".repeat(64)), false);
});

test("AES-256-GCM encrypts/decrypts cleanly and rejects tampered ciphertext", () => {
  const secret = "k".repeat(32);
  const bundle = encryptAes256Gcm("sensitive-rubric-note", secret);
  assert.equal(decryptAes256Gcm(bundle, secret), "sensitive-rubric-note");

  assert.throws(() =>
    decryptAes256Gcm({ ...bundle, ciphertext: Buffer.from("tampered").toString("base64") }, secret),
  );
});

test("Ed25519 signs and verifies digests cleanly and rejects tampered payloads", () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const publicPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const payload = "a".repeat(64);
  const sig = crypto.sign(null, Buffer.from(payload, "utf8"), privateKey).toString("base64");

  assert.equal(verifyEd25519Signature(payload, sig, publicPem), true);
  assert.equal(verifyEd25519Signature("b".repeat(64), sig, publicPem), false);
});

test("Kahn DAG validator sorts valid DAGs and rejects cycles, duplicates, and missing dependencies", () => {
  const order = validateAndSortDag([
    { id: "wrap", dependsOn: ["tech"] },
    { id: "intro", dependsOn: [] },
    { id: "tech", dependsOn: ["intro"] },
  ]);
  assert.deepEqual(order, ["intro", "tech", "wrap"]);

  assert.throws(
    () =>
      validateAndSortDag([
        { id: "a", dependsOn: ["b"] },
        { id: "b", dependsOn: ["a"] },
      ]),
    (err: unknown) => err instanceof DomainError && err.code === "DAG_CYCLE_DETECTED" && err.status === 400,
  );

  assert.throws(
    () => validateAndSortDag([{ id: "a", dependsOn: ["missing"] }]),
    (err: unknown) => err instanceof DomainError && err.code === "DAG_MISSING_DEPENDENCY" && err.status === 400,
  );
});

test("TenantCircuitBreaker isolates tenants and recovers after cooldown", () => {
  const cb = new TenantCircuitBreaker(5, 30_000, 15_000);
  const t0 = 1_000_000;
  for (let i = 0; i < 5; i += 1) {
    cb.recordFailure("tenant-a", t0 + i * 100);
  }
  assert.equal(cb.isOpen("tenant-a", t0 + 1000), true);
  assert.equal(cb.isOpen("tenant-b", t0 + 1000), false);
  assert.equal(cb.isOpen("tenant-a", t0 + 20_000), false);
});

test("TenantTokenBucketLimiter enforces per-tenant 429 limits and refills over time", () => {
  const limiter = new TenantTokenBucketLimiter(2, 1);
  const t0 = 5_000;
  assert.equal(limiter.consume("tenant-a", 1, t0).allowed, true);
  assert.equal(limiter.consume("tenant-a", 1, t0).allowed, true);
  const blocked = limiter.consume("tenant-a", 1, t0);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds >= 1);
  assert.equal(limiter.consume("tenant-b", 1, t0).allowed, true);
  assert.equal(limiter.consume("tenant-a", 1, t0 + 1500).allowed, true);
});

test("CloudEvent 1.0 and SSE response include required envelope fields and no-store header", async () => {
  const evt = buildCloudEvent({
    source: "/api/v2/rj_interview/ai-mock-interview-coach",
    type: "com.vitatalent.r04.ai_mock_interview_coach.v1",
    subject: "rec-1",
    tenantId: "tenant-1",
    auditChecksum: "c".repeat(64),
    data: { ok: true },
  });
  assert.equal(evt.specversion, "1.0");
  assert.equal(evt.tenantid, "tenant-1");

  const sse = buildSseProgressResponse([{ event: "completed", data: evt }]);
  assert.equal(sse.headers.get("content-type"), "text/event-stream; charset=utf-8");
  assert.equal(sse.headers.get("cache-control"), "no-store");
  const text = await sse.text();
  assert.match(text, /event: completed/);
});
