"use client";

import React from "react";
import {
  InteractiveStudioConsole,
  type StudioFeatureConfig,
} from "./interactive-studio-console";

const FEATURES: readonly StudioFeatureConfig[] = [
  {
    id: "R04-F61",
    label: "RPO Multi-Client Workspaces",
    endpoint: "/api/v2/rj_interview/staffing-agency-rpo-multi-client-sub-workspaces",
    sampleBody: {
      agencyParentTenantId: "agency-global-01",
      clientSlug: "fintech-acme",
      clientDisplayName: "Acme FinTech",
      brandedPortalDomain: "interviews.acme-fintech.example",
      rubricPackKey: "staff-swe-pack-v2",
      dataRetentionDays: 365,
      consolidatedBillingEnabled: true,
    },
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes,
      simulateDegraded,
    }),
  },
  {
    id: "R04-F62",
    label: "AI Reference-Check Flow",
    endpoint: "/api/v2/rj_interview/structured-reference-check-ai-voice-async-flow",
    sampleBody: {
      candidateId: "cand-ref-01",
      refereeEmail: "vp.eng@acme.example",
      expectedCompanyDomain: "acme.example",
      channel: "AI_VOICE",
      responses: [
        {
          questionId: "rq-1",
          openQuestionTopic: "Incident leadership under pressure",
          sentimentScore: 91,
          evidenceExcerpt: "Led graceful failover during peak traffic with clear post-mortem.",
        },
      ],
      summaryLatencySec: 42,
    },
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes,
      simulateDegraded,
    }),
  },
  {
    id: "R04-F63",
    label: "Embedded Firmware / RTOS Lab",
    endpoint: "/api/v2/rj_interview/embedded-cpp-firmware-rtos-simulator-lab",
    sampleBody: {
      candidateSessionId: "sess-fw-01",
      targetMcu: "ARM_CORTEX_M4",
      peripheralsTested: ["ISR", "SPI", "DMA"],
      asanErrorsCount: 0,
      cycleBudgetUsed: 48000,
      cycleBudgetLimit: 60000,
      compileAndRunMs: 3900,
    },
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes,
      simulateDegraded,
    }),
  },
  {
    id: "R04-F64",
    label: "CEFR A1–C2 Language Evaluator",
    endpoint: "/api/v2/rj_interview/certified-cefr-a1-c2-spoken-language-evaluator",
    sampleBody: {
      candidateId: "cand-lang-01",
      languageCode: "en-US",
      fluencyScore: 86,
      phonologyScore: 84,
      lexicalRangeScore: 88,
      grammarScore: 85,
      humanRaterKappa: 0.87,
    },
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes,
      simulateDegraded,
    }),
  },
  {
    id: "R04-F65",
    label: "Shadow-Calibration Training",
    endpoint: "/api/v2/rj_interview/interviewer-training-shadow-calibration-mode",
    sampleBody: {},
    review: {
      description: "An administrator assigns anonymized recordings and hidden benchmark ratings. The trainee scores one mock at a time. Three consecutive qualifying mocks grant a 30-day panel role.",
      fields: {
        trainee: { label: "Trainee UUID" }, track: { label: "Role track" },
        mocks: { label: "Calibration recordings", type: "json", hint: 'Provide 3 or more objects like {"id":"m1","recording":"opaque-reference","gold":[1,2,3,4]} inside an array.' },
      },
      actions: [
        { label: "Submit my ratings", action: "score", fields: { mockId: { label: "Mock reference" }, ratings: { label: "My ratings (1–4)", type: "json", hint: "[1,2,3,4]" } } },
        { label: "Assign reassessment", action: "assign", fields: { mock: { label: "New recording with benchmark", type: "json" } } },
        { label: "Revoke panel role", action: "revoke", fields: {} },
      ],
    },
  },
];

export function Batch13StudioClient() {
  return (
    <InteractiveStudioConsole
      title='Enterprise Expansion & Calibration'
      subtitle='RPO multi-client workspaces, structured reference checks, embedded firmware labs, CEFR language evaluation, and shadow calibration.'
      batchLabel='Batch 13 · R04-F61 – R04-F65'
      features={FEATURES}
    />
  );
}
