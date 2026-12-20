#!/usr/bin/env node
/**
 * CI & Local Verification Gate for rj-interview.
 * Validates:
 *   1. Structured JSON test report (100% pass, 0 failed, 0 skipped, total > 0).
 *   2. Diff hygiene on added production code lines:
 *      - Zero spoofable identity/role headers (x-tenant-id, x-actor-id, x-actor-roles, x-actor-permissions)
 *      - Zero non-cryptographic placeholder hashes (FNV-1a constants, createHash('md5'))
 *      - Zero volatile in-memory Map/array runtime adapters inside src/app/api/**
 *      - Zero hardcoded signing secret fallbacks in production runtime routes/guards
 *      - Zero master-tracker closing keywords (Closes #1/#2, Fixes #1/#2)
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const FORBIDDEN_PATTERNS = [
  {
    id: "SPOOFABLE_IDENTITY_HEADER",
    regex: /headers\.get\(\s*["'`](?:x-tenant-id|x-actor-id|x-actor-roles|x-actor-permissions)["'`]\s*\)/i,
    scope: (file) => file.startsWith("src/app/api/") || file.startsWith("core/"),
    message: "Do not trust spoofable client identity/role headers; resolve principal via src/lib/server-auth-guard.ts.",
  },
  {
    id: "WEAK_HASH_FNV1A_OR_MD5",
    regex: /2166136261|16777619|createHash\(\s*["'`]md5["'`]\s*\)/i,
    scope: (file) => file.startsWith("src/") || file.startsWith("core/"),
    message: "Forbidden non-cryptographic or broken hash (FNV-1a/MD5). Use node:crypto SHA-256/HMAC-SHA256.",
  },
  {
    id: "VOLATILE_IN_MEMORY_ROUTE_ADAPTER",
    regex: /\bnew\s+InMemory[A-Za-z0-9_]*(?:Adapter|Repository|Store)\s*\(/,
    scope: (file) => file.startsWith("src/app/api/"),
    message: "Volatile in-memory adapters are forbidden in production API routes; wire live Supabase repositories.",
  },
  {
    id: "HARDCODED_SIGNING_SECRET",
    regex: /RJ_INTERVIEW_SIGNING_SECRET\s*(?:\?\?|\|\|)\s*["'`][^"'`]{4,}["'`]/,
    scope: (file) => file.startsWith("src/") || file.startsWith("core/"),
    message: "Hardcoded signing secret fallback is forbidden in production code.",
  },
  {
    id: "MASTER_TRACKER_CLOSING_KEYWORD",
    regex: /\b(?:closes|fixes|resolves)\s+#(?:1|2)\b/i,
    scope: (file) => !file.startsWith("tests/") && !file.startsWith("docs/engineering/") && file !== "AGENTS.md" && file !== "CONTRIBUTING.md" && file !== ".github/pull_request_template.md" && !file.startsWith("scripts/ci/"),
    message: "Never use Closes/Fixes/Resolves #1 or #2 on multi-feature master trackers; use Part of #1 or Part of #2.",
  },
];

export function evaluateTestReport(report) {
  const errors = [];
  if (!report || typeof report !== "object") {
    return ["Test report is missing or invalid JSON object."];
  }
  const total = Number(report.total ?? 0);
  const passed = Number(report.passed ?? 0);
  const failed = Number(report.failed ?? 0);
  const skipped = Number(report.skipped ?? 0);
  if (total <= 0) errors.push("Test report must contain at least 1 executed test.");
  if (failed !== 0) errors.push(`Test report has ${failed} failed test(s); 0 allowed.`);
  if (skipped !== 0) errors.push(`Test report has ${skipped} skipped test(s); 0 allowed.`);
  if (passed !== total) errors.push(`Passed (${passed}) does not equal total (${total}).`);
  if (report.status && report.status !== "PASSED") {
    errors.push(`Test report status is ${report.status}; expected PASSED.`);
  }
  return errors;
}

export function evaluateUnifiedDiff(diffText) {
  const violations = [];
  let currentFile = "";
  const lines = diffText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.startsWith("+++ b/")) {
      currentFile = line.slice(6).trim();
      continue;
    }
    if (!line.startsWith("+") || line.startsWith("+++")) continue;
    const addedContent = line.slice(1);
    for (const rule of FORBIDDEN_PATTERNS) {
      if (rule.scope(currentFile) && rule.regex.test(addedContent)) {
        violations.push({
          rule: rule.id,
          file: currentFile,
          message: rule.message,
          snippet: addedContent.trim().slice(0, 140),
        });
      }
    }
  }
  return violations;
}

function parseCliArgs(argv) {
  const opts = { testReport: "", diffFile: "", baseRef: "" };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--test-report" && argv[i + 1]) {
      opts.testReport = argv[i + 1];
      i += 1;
    } else if (argv[i] === "--diff" && argv[i + 1]) {
      opts.diffFile = argv[i + 1];
      i += 1;
    } else if (argv[i] === "--base" && argv[i + 1]) {
      opts.baseRef = argv[i + 1];
      i += 1;
    }
  }
  return opts;
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const failures = [];

  if (opts.testReport) {
    const raw = fs.readFileSync(path.resolve(opts.testReport), "utf8");
    const parsed = JSON.parse(raw);
    for (const err of evaluateTestReport(parsed)) {
      failures.push(`TEST_REPORT: ${err}`);
    }
  }

  let diffText = "";
  if (opts.diffFile) {
    diffText = fs.readFileSync(path.resolve(opts.diffFile), "utf8");
  } else if (opts.baseRef) {
    diffText = execFileSync("git", ["diff", "--unified=0", `${opts.baseRef}...HEAD`], {
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    });
  }

  if (diffText) {
    const violations = evaluateUnifiedDiff(diffText);
    for (const v of violations) {
      failures.push(`DIFF_POLICY [${v.rule}] ${v.file}: ${v.message} (${v.snippet})`);
    }
  }

  if (failures.length > 0) {
    console.error("[verify-pr-evidence] FAILED");
    for (const f of failures) {
      console.error(`  - ${f}`);
    }
    process.exit(1);
  }

  console.log("[verify-pr-evidence] PASSED");
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isDirectRun) {
  main();
}
