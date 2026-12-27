"use client";

import React from "react";
import {
  InteractiveStudioConsole,
  type StudioFeatureConfig,
} from "./interactive-studio-console";

const FEATURES: readonly StudioFeatureConfig[] = [
  {
    id: "R04-F41",
    label: "Multi-Repo Incident-Response Lab",
    endpoint: "/api/v2/rj_interview/multi-repo-incident-response-lab",
    sampleBody: {
      candidateSessionId: "sess-sre-01",
      scenarioTitle: "Checkout Deadlock & N+1 Query Spike",
      daytonaPodBootMs: 3100,
      services: [
        {
          repoName: "orders-svc",
          commitSha: "a1b2c3d",
          seededFault: "DEADLOCK",
          pytestPassed: true,
          rootCauseIdentified: true,
        },
      ],
      prPatchSummary: "Reordered row locks and added batch preload",
    },
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes,
      simulateDegraded,
    }),
  },
  {
    id: "R04-F42",
    label: "AI-Assisted Pair-Programming",
    endpoint: "/api/v2/rj_interview/ai-assisted-pair-programming-assessment",
    sampleBody: {
      candidateSessionId: "sess-ai-01",
      copilotModel: "r38-sandbox-copilot-v1",
      promptEvents: [
        {
          promptId: "p-1",
          promptText: "Refactor auth middleware and add unit tests for expired tokens",
          acceptedWithoutEdit: false,
          testsRunAfterAccept: true,
          injectedBugCaught: true,
          securityFixApplied: true,
        },
      ],
    },
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes,
      simulateDegraded,
    }),
  },
  {
    id: "R04-F43",
    label: "R18 Panel Load-Balancer",
    endpoint: "/api/v2/rj_interview/r18-scheduling-panel-load-balancer",
    sampleBody: {
      requisitionId: "req-staff-backend-2026",
      slotStartIso: "2026-12-22T15:00:00Z",
      slotEndIso: "2026-12-22T16:00:00Z",
      requiredSkills: ["typescript", "distributed-systems"],
      roundsNeeded: 2,
      candidateTimezone: "UTC",
      interviewerPool: [
        {
          interviewerId: "int-1",
          skills: ["typescript", "distributed-systems"],
          timezone: "UTC",
          weeklyLoad: 2,
          weeklyCap: 6,
          shadowQuotaRemaining: 1,
          bookedSlots: [],
        },
        {
          interviewerId: "int-2",
          skills: ["distributed-systems"],
          timezone: "UTC",
          weeklyLoad: 1,
          weeklyCap: 5,
          shadowQuotaRemaining: 0,
          bookedSlots: [],
        },
      ],
    },
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes,
      simulateDegraded,
    }),
  },
  {
    id: "R04-F44",
    label: "Hiring-Committee Consensus Room",
    endpoint: "/api/v2/rj_interview/hiring-committee-calibration-consensus-room",
    sampleBody: {
      candidateLoopId: "loop-staff-01",
      preMeetingScoreLockEnforced: true,
      roundScorecards: [
        {
          roundId: "r1-coding",
          interviewerId: "int-1",
          scoreNormalized: 92,
          vote: "STRONG_HIRE",
          submittedBeforeLock: true,
          evidenceClipUrls: ["https://clips.vitatalent.dev/r1"],
        },
        {
          roundId: "r2-system-design",
          interviewerId: "int-2",
          scoreNormalized: 86,
          vote: "HIRE",
          submittedBeforeLock: true,
          evidenceClipUrls: ["https://clips.vitatalent.dev/r2"],
        },
      ],
    },
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes,
      simulateDegraded,
    }),
  },
  {
    id: "R04-F45",
    label: "NYC LL144 & EU AI Act Bias-Audit",
    endpoint: "/api/v2/rj_interview/nyc-ll144-eu-ai-act-bias-audit-engine",
    sampleBody: {
      auditPeriodLabel: "2026-Q4-NYC-LL144",
      regimes: ["NYC_LL144", "EU_AI_ACT_HIGH_RISK"],
      cohorts: [
        { cohortCode: "COHORT_A", applicantsTotal: 100, selectedCount: 48 },
        { cohortCode: "COHORT_B", applicantsTotal: 100, selectedCount: 44 },
      ],
    },
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes,
      simulateDegraded,
    }),
  },
];

export function Batch9StudioClient() {
  return (
    <InteractiveStudioConsole
      title='Assessment Operations & Governance'
      subtitle='Multi-repo incident labs, AI pair-programming, R18 panel load-balancing, hiring-committee consensus, and NYC LL144 / EU AI Act bias audits.'
      batchLabel='Batch 9 · R04-F41 – R04-F45'
      features={FEATURES}
    />
  );
}
