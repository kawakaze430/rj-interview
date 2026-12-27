"use client";

import React from "react";
import {
  InteractiveStudioConsole,
  type StudioFeatureConfig,
} from "./interactive-studio-console";

const FEATURES: readonly StudioFeatureConfig[] = [
  {
    id: "R04-F71",
    label: "Blind Pre-Debrief Score-Lock",
    endpoint: "/api/v2/rj_interview/blind-pre-debrief-score-lock",
    sampleBody: {},
    review: {
      description: "Use the session UUID to withhold existing and regenerated AI reports. A text reference is a standalone review. Each reviewer can lock one score. Only reviewers who have submitted can see peer evidence before the debrief.",
      fields: {
        candidateSessionId: { label: "Session reference" }, loopId: { label: "Loop reference" },
        interviewers: { label: "Reviewer IDs", type: "lines", hint: "One workspace user UUID per line. Include 2–15 reviewers and exclude the coordinator." },
        aiCompositeScore: { label: "AI score (0–100)", type: "number", optional: true },
      },
      actions: [{ label: "Lock my score", fields: {
        rating: { label: "My rating", choices: ["1", "2", "3", "4", "5"], type: "number" },
        evidenceQuotes: { label: "Evidence", type: "lines", hint: "One quote or clip reference per line. Scores are final." },
      } }],
    },
  },
  {
    id: "R04-F72",
    label: "Live API Design & Contract Studio",
    endpoint: "/api/v2/rj_interview/live-api-design-contract-review-studio",
    sampleBody: {
      candidateSessionId: "sess-f72-001",
      scenarioTitle: "Multi-Tenant Payments Ledger API",
      specFormat: "OPENAPI_3_1",
      schemaContent:
        "openapi: 3.1.0\ninfo:\n  title: Payments Ledger\n  version: 1.0.0\n  description: Versioned ledger API\npaths:\n  /v1/transfers:\n    post:\n      summary: Create transfer\n      parameters:\n        - name: Idempotency-Key\n          in: header\n          required: true\n        - name: X-Request-Id\n          in: header\n        - name: cursor\n          in: query\n      responses:\n        '201': { description: Created }\n        '400': { description: Bad Request error code message }\n        '429': { description: Retry-After rate limit }\ncomponents:\n  securitySchemes:\n    bearerAuth:\n      type: http\n      scheme: bearer\n      deprecated: false",
      mockClientTests: [
        {
          testId: "t1",
          endpointOrField: "POST /v1/transfers",
          expectedStatusOrType: "201",
          passed: true,
        },
        {
          testId: "t2",
          endpointOrField: "GET /v1/transfers?cursor=abc",
          expectedStatusOrType: "200",
          passed: true,
        },
      ],
      simulateDegraded: false,
    },
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes,
      simulateDegraded,
    }),
  },
  {
    id: "R04-F73",
    label: "Sovereign Zero-Training Vault",
    endpoint: "/api/v2/rj_interview/sovereign-zero-training-prompt-audit-vault",
    sampleBody: {
      organizationName: "EuroBank Works Council",
      worksCouncilRegion: "EU_WORKS_COUNCIL",
      vaultPassphrase: "sovereign-zdr-vault-passphrase-2026",
      retentionWindowHours: 0,
      llmCalls: [
        {
          callId: "call-001",
          providerId: "r38-eu-frankfurt-zdr",
          endpointUrl: "https://zdr.eu-central.r38.internal/v1/score",
          zeroDataRetentionCertified: true,
          promptCategory: "TRANSCRIPT",
          tokenCount: 1450,
        },
      ],
      simulateDegraded: false,
    },
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes,
      simulateDegraded,
    }),
  },
  {
    id: "R04-F74",
    label: "PSTN & WhatsApp Voice Screening",
    endpoint: "/api/v2/rj_interview/high-volume-voice-first-pstn-whatsapp-screening",
    sampleBody: {
      campaignId: "camp-frontline-rn-2026",
      channel: "WHATSAPP_VOICE_NOTE",
      languageCode: "en-US",
      concurrentScreensActive: 1200,
      turnLatencyMs: 215,
      candidateResponses: [
        {
          questionId: "q1-shift",
          availabilityConfirmed: true,
          certificationVerified: true,
          verbalClarityScore: 91,
          transcriptExcerpt: "Available for night shifts and active RN license.",
        },
      ],
      simulateDegraded: false,
    },
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes,
      simulateDegraded,
    }),
  },
  {
    id: "R04-F75",
    label: "Candidate NPS & Drop-Off Diagnostics",
    endpoint: "/api/v2/rj_interview/candidate-experience-nps-dropoff-diagnostics",
    sampleBody: {
      cohortLabel: "Q4-2026-Senior-Backend",
      surveyResponses: [
        {
          candidateSessionId: "cand-nps-1",
          npsScore: 10,
          completedInterview: true,
          dropOffStep: null,
          micFailureDetected: false,
          p95LatencyMs: 180,
          comment: "Smooth coding room and clear rubric",
        },
        {
          candidateSessionId: "cand-nps-2",
          npsScore: 5,
          completedInterview: false,
          dropOffStep: "audio_check",
          micFailureDetected: true,
          p95LatencyMs: 1450,
          comment: "Microphone dropped during setup",
        },
      ],
      simulateDegraded: false,
    },
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes,
      simulateDegraded,
    }),
  },
];

export function Batch15StudioClient() {
  return (
    <InteractiveStudioConsole
      title="Trust, API Design & Voice Scale"
      subtitle="Blind pre-debrief score-lock, live API contract studio, sovereign zero-training vault, PSTN/WhatsApp voice screening, and candidate NPS diagnostics."
      batchLabel="Batch 15 · R04-F71 – R04-F75"
      features={FEATURES}
    />
  );
}
