"use client";

import { BehavioralInterview } from "./behavioral-interview";
import {
  InteractiveStudioConsole,
  type StudioFeatureConfig,
} from "./interactive-studio-console";

const FEATURES: readonly StudioFeatureConfig[] = [
  {
    id: "R04-F06",
    label: "Behavioral Probing",
    endpoint: "/api/v2/rj_interview/behavioral-follow-up-probing",
    sampleBody: {
      sessionId: "beh-session-01",
      candidateAnswer:
        "We refactored our ingestion pipeline to eliminate backpressure drops across 12 shards.",
      competency: "ownership",
      candidateSignals: ["architecture", "latency", "postmortem"],
      maxFollowUps: 3,
      simulateDegraded: false,
    },
    defaultReviewerNotes: "Probed ownership depth.",
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes || "Probed ownership depth.",
      simulateDegraded,
    }),
  },
  {
    id: "R04-F07",
    label: "Async Screen Portals",
    endpoint: "/api/v2/rj_interview/recruiter-async-screen-portals",
    sampleBody: {
      portalTitle: "Staff distributed systems evaluation",
      jobReqId: "REQ-2026-001",
      questionPrompts: ["Walk through a high-impact production incident you resolved."],
      maxRetries: 3,
      deadlineHours: 72,
      simulateDegraded: false,
    },
    defaultReviewerNotes: "Portal verified.",
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      portalStatus: "ACTIVE",
      reviewerNotes: notes || "Portal verified.",
      triggerRetry: true,
      simulateDegraded,
    }),
  },
  {
    id: "R04-F08",
    label: "Readiness Scorecards",
    endpoint: "/api/v2/rj_interview/candidate-readiness-scorecards",
    sampleBody: {
      candidateRef: "Staff distributed systems evaluation",
      roleTarget: "Senior Platform Engineer",
      dimensions: [
        { key: "systems", label: "Systems Design", score: 88, weight: 0.5 },
        { key: "execution", label: "Execution & Reliability", score: 84, weight: 0.5 },
      ],
      capabilities: ["score:compute", "audit:hash"],
      simulateDegraded: false,
    },
    defaultReviewerNotes: "Strong readiness signals.",
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerDecision: "ADVANCE",
      reviewerNotes: notes || "Strong readiness signals.",
      simulateDegraded,
    }),
  },
  {
    id: "R04-F09",
    label: "R22 ReBAC & Isolation",
    endpoint: "/api/v2/rj_interview/r22-authzed-rebac-tenant-isolation",
    sampleBody: {
      tuple: {
        resourceType: "session",
        resourceId: "sess-100",
        relation: "editor",
        subjectType: "user",
        subjectId: "user-lead-01",
      },
      permission: "write",
      consistencyMode: "fully_consistent",
      simulateOutboxFailure: false,
      simulateDegraded: false,
    },
    defaultReviewerNotes: "Replayed pending outbox entry.",
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      replayOutbox: true,
      incidentResolutionNote: notes || "Replayed pending outbox entry.",
      simulateDegraded,
    }),
  },
  {
    id: "R04-F10",
    label: "R38 AI Router & DLP",
    endpoint: "/api/v2/rj_interview/r38-unified-ai-router-dlp-guardrails",
    sampleBody: {
      prompt: "Staff distributed systems evaluation",
      taskKind: "interview_coach",
      maxCostPer1kTokensUsd: 0.015,
      maxLatencyMs: 1200,
      minQualityScore: 0.75,
      enforceDlpRedaction: true,
      simulateDegraded: false,
    },
    defaultReviewerNotes: "Confirmed Pareto routing trace.",
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerOverrideNote: notes || "Confirmed Pareto routing trace.",
      simulateDegraded,
    }),
  },
];

export function Batch2StudioClient() {
  return (
    <>
    <BehavioralInterview />
    <InteractiveStudioConsole
      batchLabel="Batch 2 · Assessments (R04-F06–R04-F10)"
      title="Aural Platform Controls & AI Routing (R04-F06 – R04-F10)"
      subtitle="Production console for behavioral probing, async portals, readiness scorecards, R22 ReBAC isolation, and R38 Pareto AI routing with DLP guardrails."
      features={FEATURES}
    />
    </>
  );
}
