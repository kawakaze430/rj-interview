"use client";

import {
  InteractiveStudioConsole,
  type StudioFeatureConfig,
} from "./interactive-studio-console";

const FEATURES: readonly StudioFeatureConfig[] = [
  {
    id: "R04-F11",
    label: "R07 Telemetry & SLO",
    endpoint: "/api/v2/rj_interview/r07-telemetry-error-usage-metering-hook",
    sampleBody: {
      serviceName: "interview-platform-check",
      windowSeconds: 60,
      headSampleRate: 0.1,
      latencyThresholdMs: 500,
      costAnomalyUsd: 0.5,
      spans: [
        { traceId: "tr-001", spanName: "score", durationMs: 120, statusCode: 200, costUsd: 0.01 },
        { traceId: "tr-002", spanName: "llm", durationMs: 920, statusCode: 500, costUsd: 0.65 },
      ],
      simulateDegraded: false,
    },
    defaultReviewerNotes: "Reviewed.",
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      acknowledgeAnomaly: true,
      reviewerNotes: notes || "Reviewed.",
      simulateDegraded,
    }),
  },
  {
    id: "R04-F12",
    label: "Typed MCP Server",
    endpoint: "/api/v2/rj_interview/typed-mcp-server-tool-schema-contract",
    sampleBody: {
      toolName: "rubric.score",
      arguments: { note: "interview-platform-check" },
      capabilityToken: "cap_token_placeholder_0123456789",
      requireHumanApproval: false,
      simulateDegraded: false,
    },
    defaultReviewerNotes: "Approved.",
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      approvalDecision: "APPROVED",
      reviewerNotes: notes || "Approved.",
      simulateDegraded,
    }),
  },
  {
    id: "R04-F13",
    label: "R03 CloudEvents Bridge",
    endpoint: "/api/v2/rj_interview/r03-cloudevents-durable-workflow-bridge",
    sampleBody: {
      workflowKey: "interview-platform-check",
      eventType: "com.vitatalent.r04.interview.completed.v1",
      payload: { source: "studio" },
      maxAttempts: 5,
      simulateDegraded: false,
    },
    defaultReviewerNotes: "Dispatched.",
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      action: "POLL_DISPATCH",
      reviewerNotes: notes || "Dispatched.",
      simulateDegraded,
    }),
  },
  {
    id: "R04-F14",
    label: "R24 Hybrid Search",
    endpoint: "/api/v2/rj_interview/r24-hybrid-lexical-vector-search-adapter",
    sampleBody: {
      query: "interview-platform-check",
      queryEmbedding: [0.8, 0.2, 0.1, 0.5],
      corpus: [
        {
          docId: "d-1",
          title: "Distributed Backpressure",
          body: "Queue backpressure and idempotency patterns for high throughput.",
          embedding: [0.82, 0.19, 0.09, 0.48],
          tags: ["systems"],
        },
        {
          docId: "d-2",
          title: "STAR Behavioral Rubric",
          body: "Structured scoring for situation task action result answers.",
          embedding: [0.1, 0.9, 0.2, 0.1],
          tags: ["rubric"],
        },
      ],
      topK: 5,
      simulateDegraded: false,
    },
    defaultReviewerNotes: "Checkpoint verified.",
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes || "Checkpoint verified.",
      simulateDegraded,
    }),
  },
  {
    id: "R04-F15",
    label: "Automated CI Suite",
    endpoint: "/api/v2/rj_interview/automated-contract-load-regression-ci-suite",
    sampleBody: {
      commitSha: "0986c02",
      branchName: "interview-platform-check",
      checks: [
        { suiteName: "contract-v1", category: "contract", passed: true, durationMs: 1200 },
        { suiteName: "idor-fuzz", category: "idor_fuzz", passed: true, durationMs: 850 },
      ],
      maxRuntimeMinutes: 8,
      simulateDegraded: false,
    },
    defaultReviewerNotes: "Signed off.",
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerSignOff: "APPROVED",
      reviewerNotes: notes || "Signed off.",
      simulateDegraded,
    }),
  },
];

export function Batch3StudioClient() {
  return (
    <InteractiveStudioConsole
      batchLabel="Batch 3 · Observability (R04-F11–R04-F15)"
      title="Observability, MCP, Search & CI Controls (R04-F11 – R04-F15)"
      subtitle="Production console for adaptive telemetry, typed MCP approvals, CloudEvents outbox, hybrid BM25+vector search, and CI quality snapshots."
      features={FEATURES}
    />
  );
}
