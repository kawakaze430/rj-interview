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
    sampleBody: {},
    review: {
      description: "An administrator assigns a versioned calibrated bank to a different participant. The participant sees one item at a time. Options are numbered from 1.",
      fields: {
        candidateSessionId: { label: "Session reference" }, participant: { label: "Participant UUID" },
        bankRevision: { label: "Approved calibration reference" },
        fixedForm: {label:"Signed fixed control",type:"json",optional:true,hint:"Ordered itemIds and calibration signature"},
        fixedFormItemCount: { label: "Item limit or signed form length", type: "number" },
        bank: { label: "Calibrated items", type: "json", hint: '[{"itemId":"1","prompt":"2+2?","options":["3","4"],"answer":2,"difficultyB":0,"discriminationA":1,"guessingC":0.2}]' },
      },
      actions: [{ label: "Submit answer", fields: { itemId: { label: "Current item ID" }, choice: { label: "Option number", type: "number" } } }],
    },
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
