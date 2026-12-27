"use client";

import {
  InteractiveStudioConsole,
  type StudioFeatureConfig,
} from "./interactive-studio-console";

const FEATURES: readonly StudioFeatureConfig[] = [
  {
    id: "R04-F21",
    label: "Edge Caching & Latency",
    endpoint: "/api/v2/rj_interview/edge-caching-streaming-latency-optimization",
    sampleBody: {
      routeKey: "/api/v1/sessions",
      cacheTier: "edge_lru",
      ttlSeconds: 120,
      singleflightEnabled: true,
      baselineP95Ms: 220,
      observedSamplesMs: [45, 52, 60, 72, 85],
      coalescedRequests: 14,
      cacheHits: 85,
      cacheMisses: 15,
    },
    defaultReviewerNotes: "Edge caching telemetry verified.",
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes || "Edge caching telemetry verified.",
      simulateDegraded,
    }),
  },
  {
    id: "R04-F22",
    label: "CRDT Co-Editing & Presence",
    endpoint: "/api/v2/rj_interview/r11-crdt-multiplayer-co-editing-presence",
    sampleBody: {
      documentId: "whiteboard-1",
      roomId: "room-whiteboard-1",
      stateVector: { "client-u1": 3 },
      editors: [
        {
          clientId: "client-u1",
          actorId: "u1",
          displayName: "Lead Interviewer",
          color: "#2563eb",
          status: "active",
        },
      ],
    },
    defaultReviewerNotes: "Synced collaborative whiteboard snapshot.",
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      operations: [
        {
          opId: `op-${row.version + 1}`,
          clientId: "client-u1",
          lamportClock: row.version + 1,
          path: "notes",
          kind: "replace",
          value: notes || "Synced collaborative whiteboard snapshot.",
        },
      ],
      simulateDegraded,
    }),
  },
  {
    id: "R04-F23",
    label: "Embedded BI Dashboards",
    endpoint: "/api/v2/rj_interview/r37-embedded-analytics-executive-dashboards",
    sampleBody: {
      dashboardTitle: "Executive Hiring Funnel",
      widgets: ["funnel_conversion", "rubric_score_distribution"],
      cadence: "WEEKLY",
      embedTtlSeconds: 900,
    },
    defaultReviewerNotes: "Verified embedded analytics schedule.",
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes || "Verified embedded analytics schedule.",
      simulateDegraded,
    }),
  },
  {
    id: "R04-F24",
    label: "Deterministic PDF Export",
    endpoint: "/api/v2/rj_interview/r01-deterministic-pdf-branded-report-export",
    sampleBody: {
      reportTitle: "Candidate Debrief Packet",
      templateId: "executive-debrief-v1",
    },
    defaultReviewerNotes: "Verified deterministic PDF export checksum.",
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes || "Verified deterministic PDF export checksum.",
      simulateDegraded,
    }),
  },
  {
    id: "R04-F25",
    label: "Feature Flags & Rollouts",
    endpoint: "/api/v2/rj_interview/r16-feature-flags-controlled-rollout-sdk",
    sampleBody: {
      flagKey: "live_rubric_v2",
      subjectKey: "org-alpha",
      rolloutPercentage: 50,
    },
    defaultReviewerNotes: "Controlled rollout cohort verified.",
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes || "Controlled rollout cohort verified.",
      simulateDegraded,
    }),
  },
];

export function Batch5StudioClient() {
  return (
    <InteractiveStudioConsole
      batchLabel="Batch 5 · Growth (R04-F21–R04-F25)"
      title="Growth & Scale Studio (Batch 5: F21–F25)"
      subtitle="Manage edge latency benchmarks, CRDT co-editing snapshots, embedded BI JWT schedules, deterministic PDF exports, and feature flag rollouts."
      features={FEATURES}
    />
  );
}
