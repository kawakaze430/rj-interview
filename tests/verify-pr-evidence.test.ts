import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateTestReport,
  evaluateUnifiedDiff,
} from "../scripts/ci/verify-pr-evidence.mjs";

test("evaluateTestReport passes on 100% passing report with zero skipped", () => {
  const errors = evaluateTestReport({
    status: "PASSED",
    total: 12,
    passed: 12,
    failed: 0,
    skipped: 0,
  });
  assert.deepEqual(errors, []);
});

test("evaluateTestReport rejects skipped, failed, or empty reports", () => {
  assert.ok(
    evaluateTestReport({ status: "PASSED", total: 5, passed: 4, failed: 0, skipped: 1 }).length > 0,
  );
  assert.ok(
    evaluateTestReport({ status: "FAILED", total: 5, passed: 4, failed: 1, skipped: 0 }).length > 0,
  );
  assert.ok(
    evaluateTestReport({ status: "PASSED", total: 0, passed: 0, failed: 0, skipped: 0 }).length > 0,
  );
});

test("evaluateUnifiedDiff catches spoofable headers, FNV-1a, volatile route adapters, and tracker closing keywords", () => {
  const badDiff = [
    "+++ b/src/app/api/v2/rj_interview/demo/route.ts",
    '+const tenant = req.headers.get("x-tenant-id");',
    "+const adapter = new InMemoryDemoAdapter();",
    "+const h = 2166136261;",
    '+const secret = process.env.RJ_INTERVIEW_SIGNING_SECRET ?? "hardcoded-secret-123";',
    "+++ b/CHANGELOG.md",
    "+Closes #1",
  ].join("\n");

  const violations = evaluateUnifiedDiff(badDiff);
  const rules = new Set(violations.map((v) => v.rule));
  assert.ok(rules.has("SPOOFABLE_IDENTITY_HEADER"));
  assert.ok(rules.has("VOLATILE_IN_MEMORY_ROUTE_ADAPTER"));
  assert.ok(rules.has("WEAK_HASH_FNV1A_OR_MD5"));
  assert.ok(rules.has("HARDCODED_SIGNING_SECRET"));
  assert.ok(rules.has("MASTER_TRACKER_CLOSING_KEYWORD"));
});

test("evaluateUnifiedDiff accepts clean production code using Part of #1", () => {
  const goodDiff = [
    "+++ b/src/app/api/v2/rj_interview/ai-mock-interview-coach/route.ts",
    "+const auth = await authenticateServerRequest(request);",
    "+const repo = createSupabaseCoachRepository();",
    "+++ b/README.md",
    "+Part of #1 (R04-F01)",
  ].join("\n");

  const violations = evaluateUnifiedDiff(goodDiff);
  assert.deepEqual(violations, []);
});
