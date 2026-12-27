"use client";

import {
  InteractiveStudioConsole,
  type StudioFeatureConfig,
} from "./interactive-studio-console";

const FEATURES: readonly StudioFeatureConfig[] = [
  {
    id: "R04-F01",
    label: "AI Mock Coach",
    endpoint: "/api/v2/rj_interview/ai-mock-interview-coach",
    sampleBody: {
      candidateName: "Senior Systems Engineer",
      targetRole: "Staff Backend Engineer",
      difficulty: "senior",
      stages: [
        {
          id: "intro",
          stageType: "intro",
          promptTemplate: "Introduce a complex distributed system you led.",
          dependsOn: [],
          timeBudgetSec: 180,
        },
        {
          id: "deep-dive",
          stageType: "system_design",
          promptTemplate: "Explain failover, backpressure, and tail-latency bounds.",
          dependsOn: ["intro"],
          timeBudgetSec: 600,
        },
      ],
      simulateDegraded: false,
    },
    defaultReviewerNotes: "We cut P95 latency by 65% using partitioned queues.",
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      candidateTurn: notes || "We cut P95 latency by 65% using partitioned queues.",
      simulateDegraded,
    }),
  },
  {
    id: "R04-F02",
    label: "Live STAR Rubric",
    endpoint: "/api/v2/rj_interview/live-rubric-star-scoring",
    sampleBody: {
      sessionId: "studio-session-01",
      candidateResponse:
        "Situation: Our API latency spiked to 900ms. Task: Cut P95 below 180ms. Action: Implemented connection pooling and read caching. Result: Reduced P95 by 78% with zero downtime.",
      roleLevel: "senior",
      rubricCriteria: [
        { id: "star-clarity", name: "STAR Clarity", weight: 0.5 },
        { id: "technical-depth", name: "Technical Depth", weight: 0.5 },
      ],
      simulateDegraded: false,
    },
    defaultReviewerNotes: "Verified quantitative STAR impact.",
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes || "Verified quantitative STAR impact.",
      simulateDegraded,
    }),
  },
  {
    id: "R04-F03",
    label: "Coding Whiteboard",
    endpoint: "/api/v2/rj_interview/coding-whiteboard-system-design-sim",
    sampleBody: {
      sessionTitle: "Senior Systems Engineer",
      language: "typescript",
      codeSnapshot: "export function rateLimit(tokens: number) { return tokens > 0; }",
      nodes: [{ id: "api-gw", label: "API Gateway", kind: "service", x: 100, y: 120 }],
      edges: [],
      clientId: "studio-client-1",
      simulateDegraded: false,
    },
    defaultReviewerNotes: "Worker Pool",
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      clientId: "studio-client-1",
      lamportClock: row.version + 1,
      vectorClock: { "studio-client-1": row.version + 1 },
      operations: [
        {
          op: "upsert_node",
          targetId: `svc-${row.version + 1}`,
          data: { label: notes || "Worker Pool", kind: "worker", x: 260, y: 180 },
        },
      ],
      compactSnapshot: true,
      simulateDegraded,
    }),
  },
  {
    id: "R04-F04",
    label: "Accent & Pacing",
    endpoint: "/api/v2/rj_interview/multilingual-accent-pacing-analysis",
    sampleBody: {
      sessionId: "pacing-session-01",
      locale: "en-US",
      transcript:
        "We architected a multi-region ingestion pipeline that processed fifty thousand events per second with strict idempotency guarantees.",
      durationSeconds: 18,
      simulateDegraded: false,
    },
    defaultReviewerNotes: "Clear pacing and strong enunciation.",
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerCalibrationNote: notes || "Clear pacing and strong enunciation.",
      simulateDegraded,
    }),
  },
  {
    id: "R04-F05",
    label: "Resume Question Bank",
    endpoint: "/api/v2/rj_interview/r19-resume-grounded-question-bank",
    sampleBody: {
      resumeDigestSha256: "a".repeat(64),
      targetRole: "Senior Systems Engineer",
      blindRedaction: true,
      claims: [
        {
          claimId: "claim-1",
          section: "experience",
          excerpt: "Built zero-downtime Postgres migration pipeline for 40M active rows.",
          skills: ["PostgreSQL", "TypeScript", "Distributed Systems"],
        },
      ],
      policyRules: [
        {
          id: "rule-redact",
          category: "blind_redaction",
          expression: "strip_pii == true",
          dependsOn: [],
          failClosed: true,
        },
        {
          id: "rule-ground",
          category: "resume_grounding",
          expression: "claims.length > 0",
          dependsOn: ["rule-redact"],
          failClosed: true,
        },
      ],
      simulateDegraded: false,
    },
    defaultReviewerNotes: "Approved grounded questions for panel.",
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerApprovalNote: notes || "Approved grounded questions for panel.",
      simulateDegraded,
    }),
  },
];

export function Batch1StudioClient() {
  return (
    <InteractiveStudioConsole
      batchLabel="Batch 1 · Core (R04-F01–R04-F05)"
      title="Aural Core Interview Studio (R04-F01 – R04-F05)"
      subtitle="Production tenant-isolated execution console backed by live Supabase persistence, optimistic locking, and deterministic SES-2 fallback."
      features={FEATURES}
    />
  );
}
