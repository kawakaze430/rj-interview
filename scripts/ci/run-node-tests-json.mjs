#!/usr/bin/env node
/**
 * Runs Node's native test runner with tsx and writes a structured JSON report
 * suitable for scripts/ci/verify-pr-evidence.mjs --test-report.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

function parseArgs(argv) {
  const args = { out: "", files: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--out" && argv[i + 1]) {
      args.out = argv[i + 1];
      i += 1;
    } else if (!token.startsWith("--")) {
      args.files.push(token);
    }
  }
  return args;
}

const { out, files } = parseArgs(process.argv.slice(2));
if (files.length === 0) {
  console.error("Usage: node scripts/ci/run-node-tests-json.mjs --out <report.json> <test-files...>");
  process.exit(2);
}

const startedAt = Date.now();
const proc = spawnSync(
  process.execPath,
  ["--import", "tsx", "--test", "--test-reporter=tap", ...files],
  { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
);
const durationMs = Date.now() - startedAt;

const stdout = proc.stdout ?? "";
const stderr = proc.stderr ?? "";

let passed = 0;
let failed = 0;
let skipped = 0;
const failures = [];

for (const line of stdout.split(/\r?\n/)) {
  const trimmed = line.trim();
  if (/^ok \d+/.test(trimmed)) {
    if (/# SKIP\b/i.test(trimmed) || /# TODO\b/i.test(trimmed)) {
      skipped += 1;
    } else {
      passed += 1;
    }
  } else if (/^not ok \d+/.test(trimmed)) {
    failed += 1;
    failures.push(trimmed);
  }
}

const total = passed + failed + skipped;
const report = {
  runner: "node:test",
  generatedAt: new Date().toISOString(),
  exitCode: proc.status ?? 1,
  status: proc.status === 0 && failed === 0 && skipped === 0 && total > 0 ? "PASSED" : "FAILED",
  total,
  passed,
  failed,
  skipped,
  durationMs,
  files,
  failures,
};

if (out) {
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(report, null, 2) + "\n", "utf8");
}

if (stderr.trim()) {
  process.stderr.write(stderr);
}
console.log(
  `[run-node-tests-json] status=${report.status} total=${total} passed=${passed} failed=${failed} skipped=${skipped} durationMs=${durationMs}`,
);
if (failures.length > 0) {
  // Report the failing test location without echoing payloads or assertion values.
  for (const line of stdout.split(/\r?\n/)) {
    const frame = line.match(/\b(tests\/[\w./-]+\.test\.ts:\d+:\d+)\b/);
    if (frame) console.error("  Test location:", frame[1]);
  }
  for (const f of failures) {
    console.error(`  FAIL: ${f}`);
  }
}

process.exit(report.status === "PASSED" ? 0 : 1);
