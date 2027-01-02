"use client";

import React from "react";
import {
  InteractiveStudioConsole,
  type StudioFeatureConfig,
} from "./interactive-studio-console";

const FEATURES: readonly StudioFeatureConfig[] = [
  {
    id: "R04-F56",
    label: "Low-Bandwidth Recovery",
    endpoint: "/api/v2/rj_interview/low-bandwidth-audio-first-resilience-recovery",
    sampleBody: {
      candidateSessionId: "sess-bw-01",
      networkProfile: "3G",
      disconnectDurationSec: 45,
      bufferedTurnIds: ["t1", "t2", "t3"],
      replayedTurnIds: ["t1", "t2", "t3"],
      codeSnapshotSha256: "abc123",
      reconnectedCodeSnapshotSha256: "abc123",
      lastQuestionId: "q-sysdesign-02",
    },
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes,
      simulateDegraded,
    }),
  },
  {
    id: "R04-F57",
    label: "90/180-Day Predictive Validity",
    endpoint: "/api/v2/rj_interview/post-hire-90-180-day-predictive-validity-tracker",
    sampleBody: {},
    review: {
      description: "Freeze a consented rubric cohort, then join 90- or 180-day HRIS outcomes by opaque subject token. Results require at least 50 complete pairs.",
      fields: {
        cohort: { label: "Cohort UUID" }, rubricVersion: { label: "Rubric version UUID" }, dimension: { label: "Dimension code" },
        horizonDays: { label: "Follow-up day", choices: ["90","180"], type: "number" },
        interviews: { label: "Frozen interviews", type: "json", hint: 'List objects with a 64-character hex token, score from 0 to 100 and consent set to true. Optionally include questions with questionId (UUID) and score (0–100). Review pruning suggestions with a human.' },
      },
      actions: [
        { label: "Import outcomes", action: "join", fields: {
          version: { label: "HRIS revision", type: "number" }, rubricVersion: { label: "Rubric version UUID" },
          outcomes: { label: "Outcome rows", type: "json", hint: "List objects with token, consent, day and rating (1–5 or null)." },
        } },
        { label: "Withdraw subject", action: "withdraw", fields: { token: { label: "Subject token" } } },
      ],
    },
  },
  {
    id: "R04-F58",
    label: "Career-Ladder Mapper (L3–L8)",
    endpoint: "/api/v2/rj_interview/enterprise-career-ladder-leveling-mapper-l3-l8",
    sampleBody: {},
    review: {
      description: "Use a frozen L3–L8 ladder, one scale per skill, and evidence from the same rubric version. Record an independent level before viewing the recommendation. Provide three or more skills for radar comparison.",
      fields: {
        session: { label: "Session reference" }, track: { label: "Career track" },
        target: { label: "Target level", choices: ["L3","L4","L5","L6","L7","L8"] },
        reviewer: { label: "Independent reviewer UUID" }, revision: { label: "Ladder version", type: "number" },
        skills: { label: "Skill scales", type: "json", hint: '[{"skill":"design","max":100,"bars":[0,55,67,77,85,93]}]' },
        evidence: { label: "Rubric evidence", type: "json", hint: '[{"skill":"design","score":75,"source":"round-4","revision":1}]' },
      },
      actions: [{ label: "Record independent level", fields: {
        level: { label: "Reviewer level", choices: ["L3","L4","L5","L6","L7","L8"] },
        digest: { label: "Ladder digest" }, rationale: { label: "Rationale", type: "text" },
      } }],
    },
  },
  {
    id: "R04-F59",
    label: "DB Query-Plan Tuning Lab",
    endpoint: "/api/v2/rj_interview/live-db-query-plan-concurrency-tuning-lab",
    sampleBody: {
      candidateSessionId: "sess-db-01",
      engine: "POSTGRES_17",
      rowCountSeeded: 10000000,
      baselineP95Ms: 850,
      optimizedP95Ms: 120,
      deadlocksBefore: 3,
      deadlocksAfter: 0,
      indexesAdded: ["idx_orders_tenant_created"],
      benchmarkDurationMs: 2400,
    },
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes,
      simulateDegraded,
    }),
  },
  {
    id: "R04-F60",
    label: "Silver-Medalist Feedback Pool",
    endpoint: "/api/v2/rj_interview/automated-candidate-feedback-silver-medalist-pool",
    sampleBody: {
      candidateId: "cand-silver-01",
      roleFamily: "Staff Backend Engineering",
      finalScorePct: 84,
      strengths: ["Clear trade-off analysis", "Strong database intuition"],
      growthAreas: ["Multi-region failover practice"],
      proposedFeedbackDraft: "Thank you for interviewing; we appreciated your thoughtful systems walkthrough.",
      legalTemplateId: "tpl-std-v3",
      targetCrmPoolKey: "silver-staff-backend",
    },
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes,
      simulateDegraded,
    }),
  },
];

export function Batch12StudioClient() {
  return (
    <InteractiveStudioConsole
      title='Outcomes & Predictive Analytics'
      subtitle='Low-bandwidth recovery, 90/180-day predictive validity, L3–L8 career-ladder mapping, DB query-plan tuning, and silver-medalist pools.'
      batchLabel='Batch 12 · R04-F56 – R04-F60'
      features={FEATURES}
    />
  );
}
