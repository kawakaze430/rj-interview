"use client";

import React from "react";
import {
  InteractiveStudioConsole,
  type StudioFeatureConfig,
} from "./interactive-studio-console";

const FEATURES: readonly StudioFeatureConfig[] = [
  {
    id: "R04-F51",
    label: "Multi-Round Signal Synthesis",
    endpoint: "/api/v2/rj_interview/multi-round-signal-synthesis-contradiction-detector",
    sampleBody: {
      candidateLoopId: "loop-staff-01",
      signals: [
        {
          roundId: "r1-screen",
          roundType: "AI_SCREEN",
          skillKey: "distributed_transactions",
          normalizedRating: 92,
          claimPolarity: "POSITIVE",
          transcriptTimestampSec: 120,
          quoteExcerpt: "Designed idempotent saga workflows in production.",
        },
        {
          roundId: "r2-sysdesign",
          roundType: "SYSTEM_DESIGN",
          skillKey: "distributed_transactions",
          normalizedRating: 55,
          claimPolarity: "NEGATIVE",
          transcriptTimestampSec: 780,
          quoteExcerpt: "Could not explain compensating transactions.",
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
    id: "R04-F52",
    label: "AppSec & Threat-Modeling Room",
    endpoint: "/api/v2/rj_interview/appsec-threat-modeling-live-assessment",
    sampleBody: {
      candidateSessionId: "sess-appsec-01",
      networkIsolated: true,
      pocExecutionMs: 2800,
      strideCategoriesCovered: ["SPOOFING", "TAMPERING", "INFO_DISCLOSURE", "ELEVATION_OF_PRIVILEGE"],
      vulnerabilityPatches: [
        {
          vulnId: "owasp-a01-idor",
          owaspCategory: "A01:Broken Access Control",
          prePatchExploitSucceeded: true,
          postPatchExploitBlocked: true,
          regressionTestsPassed: true,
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
    id: "R04-F53",
    label: "Executive & PM Case-Study Room",
    endpoint: "/api/v2/rj_interview/executive-pm-live-case-study-model-room",
    sampleBody: {
      candidateSessionId: "sess-pm-01",
      caseType: "UNIT_ECONOMICS",
      cells: [
        { cellRef: "B1", label: "ARPU", numericValue: 200, isOutputCell: false },
        { cellRef: "B2", label: "Gross Margin %", numericValue: 0.8, isOutputCell: false },
        {
          cellRef: "B3",
          label: "Monthly Gross Margin",
          formula: "=B1*B2",
          numericValue: 160,
          isOutputCell: true,
          dependsOn: ["B1", "B2"],
        },
      ],
      cacUsd: 1600,
      ltvUsd: 6400,
      monthlyGrossMarginUsd: 160,
    },
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes,
      simulateDegraded,
    }),
  },
  {
    id: "R04-F54",
    label: "Assessment Pack Governance",
    endpoint: "/api/v2/rj_interview/assessment-pack-governance-legal-sign-off",
    sampleBody: {},
    review: {
      description: "The workspace owner assigns three independent administrators. Capture an inactive interview to start live governance for the workspace. All live sessions then require an approved snapshot. Recapture after edits.",
      fields: {
        packKey: { label: "Pack name" }, prompt: { label: "Prompt or rubric", type: "text" },
        HR: { label: "HR administrator UUID" }, LEGAL: { label: "Legal administrator UUID" },
        BAR_RAISER: { label: "Bar raiser administrator UUID" },
      },
      actions: [
        { label: "Capture live interview", action: "bind", fields: { interviewId: { label: "Interview UUID" } } },
        { label: "Approve current digest", action: "approve", fields: { digest: { label: "Reviewed digest" } } },
        { label: "Publish approved pack", action: "publish", fields: {} },
        { label: "Withdraw approval or publication", action: "revoke", fields: {} },
        { label: "Revise pack", action: "revise", fields: { prompt: { label: "New content", type: "text" } } },
        { label: "Issue execution receipt", action: "execute", fields: { digest: { label: "Scheduled digest" }, run: { label: "Run UUID" } } },
      ],
    },
  },
  {
    id: "R04-F55",
    label: "Liveness & Gov-ID Pre-Check",
    endpoint: "/api/v2/rj_interview/candidate-liveness-gov-id-pre-check-bridge",
    sampleBody: {
      candidateSessionId: "sess-idv-01",
      consentGranted: true,
      documentType: "PASSPORT",
      livenessScore: 0.96,
      faceMatchScore: 0.94,
      ocrIntegrityPassed: true,
      ephemeralSelfieToken: "eph-selfie-sample",
      ephemeralIdDocumentToken: "eph-doc-sample",
    },
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes,
      simulateDegraded,
    }),
  },
];

export function Batch11StudioClient() {
  return (
    <InteractiveStudioConsole
      title='Governance & Verification'
      subtitle='Multi-round signal contradiction synthesis, AppSec threat modeling, exec/PM case rooms, pack governance, and liveness verification.'
      batchLabel='Batch 11 · R04-F51 – R04-F55'
      features={FEATURES}
    />
  );
}
