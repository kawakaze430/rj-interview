"use client";

import React from "react";
import {
  InteractiveStudioConsole,
  type StudioFeatureConfig,
} from "./interactive-studio-console";

const FEATURES: readonly StudioFeatureConfig[] = [
  {
    id: "R04-F66",
    label: "Keystroke Authorship Forensics",
    endpoint: "/api/v2/rj_interview/keystroke-timeline-authorship-forensics",
    sampleBody: {
      candidateSessionId: "sess-ks-01",
      sessionDurationSec: 3600,
      logPayloadBytes: 185000,
      events: [
        { offsetSec: 120, kind: "TYPING_BURST", linesAdded: 18, charsDelta: 520, sourceTag: "EDITOR_LOCAL" },
        { offsetSec: 420, kind: "DEBUG_RUN", linesAdded: 4, charsDelta: 110, sourceTag: "EDITOR_LOCAL" },
        { offsetSec: 780, kind: "SYNTAX_FIX", linesAdded: 2, charsDelta: 40, sourceTag: "EDITOR_LOCAL" },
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
    id: "R04-F67",
    label: "IRT Adaptive Testing Engine",
    endpoint: "/api/v2/rj_interview/computerized-adaptive-testing-irt-engine",
    sampleBody: {
      candidateSessionId: "sess-irt-01",
      fixedFormItemCount: 30,
      responses: [
        { itemId: "i1", difficultyB: 0.0, discriminationA: 1.6, guessingC: 0.2, correct: true },
        { itemId: "i2", difficultyB: 0.8, discriminationA: 1.8, guessingC: 0.15, correct: true },
        { itemId: "i3", difficultyB: 1.5, discriminationA: 2.0, guessingC: 0.1, correct: false },
        { itemId: "i4", difficultyB: 1.1, discriminationA: 1.9, guessingC: 0.15, correct: true },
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
    id: "R04-F68",
    label: "Sovereign Regional Pinning",
    endpoint: "/api/v2/rj_interview/sovereign-regional-media-recording-pinning",
    sampleBody: {
      orgPolicyKey: "eu-gdpr-sovereign-v1",
      pinnedRegion: "EU",
      turnRelayRegion: "EU",
      s3BucketRegion: "EU",
      postgresReplicaRegion: "EU",
      crossBorderReplicationEnabled: false,
      complianceRegime: "GDPR",
    },
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes,
      simulateDegraded,
    }),
  },
  {
    id: "R04-F69",
    label: "CX De-Escalation Simulator",
    endpoint: "/api/v2/rj_interview/live-customer-support-de-escalation-simulator",
    sampleBody: {
      candidateSessionId: "sess-cx-01",
      personaSeverity: "ESCALATED_CHURN_RISK",
      ticketsHandled: [
        {
          ticketId: "t-101",
          channel: "VOICE",
          empathyScore: 90,
          policyAdherenceScore: 88,
          resolutionAccuracyScore: 92,
          deEscalated: true,
        },
        {
          ticketId: "t-102",
          channel: "CHAT",
          empathyScore: 85,
          policyAdherenceScore: 91,
          resolutionAccuracyScore: 87,
          deEscalated: true,
        },
      ],
      scoringLatencyMs: 2100,
    },
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes,
      simulateDegraded,
    }),
  },
  {
    id: "R04-F70",
    label: "Accommodations & R18 Extra-Time",
    endpoint: "/api/v2/rj_interview/automated-accommodations-r18-extra-time-flow",
    sampleBody: {
      candidateSessionId: "sess-acc-01",
      baseDurationMinutes: 60,
      timerMultiplier: 1.5,
      screenReaderMode: true,
      liveCaptionsEnabled: true,
      textOnlyMode: false,
      complianceFramework: "ADA",
    },
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes,
      simulateDegraded,
    }),
  },
];

export function Batch14StudioClient() {
  return (
    <InteractiveStudioConsole
      title='Forensics, IRT & Accommodations'
      subtitle='Keystroke authorship forensics, IRT adaptive testing, sovereign regional pinning, CX de-escalation simulator, and ADA/EAA accommodations.'
      batchLabel='Batch 14 · R04-F66 – R04-F70'
      features={FEATURES}
    />
  );
}
