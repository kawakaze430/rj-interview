"use client";

import {
  InteractiveStudioConsole,
  type StudioFeatureConfig,
} from "./interactive-studio-console";

const FEATURES: readonly StudioFeatureConfig[] = [
  {
    id: "R04-F26",
    label: "Branded Email Edge & Reply Pipe",
    endpoint: "/api/v2/rj_interview/r25-branded-email-edge-inbound-reply-pipe",
    sampleBody: {
      direction: "OUTBOUND",
      fromDomain: "interviews.vitatalent.dev",
      recipientEmail: "candidate@example.com",
      subject: "Your Technical Interview Invitation",
      bodyPreview: "Welcome to your live system design and STAR rubric session.",
      mtaStsEnforced: true,
    },
    defaultReviewerNotes: "Verified DKIM/MTA-STS delivery from Integrations Console",
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      deliveryState: "DELIVERED",
      reviewerNotes: notes || "Verified DKIM/MTA-STS delivery from Integrations Console",
      simulateDegraded,
    }),
  },
  {
    id: "R04-F27",
    label: "SSO, SCIM & Immutable Audit Log",
    endpoint: "/api/v2/rj_interview/sso-saml-oidc-scim-immutable-audit-log",
    sampleBody: {
      protocol: "SCIM_2_0",
      idpDomain: "okta.example.com",
      idpEntityId: "https://okta.example.com/app/vitatalent",
      scimGroups: [
        {
          groupId: "grp-interviewers",
          groupName: "Engineering Interviewers",
          targetRole: "interviewer",
          memberEmails: ["lead@example.com", "panelist@example.com"],
        },
      ],
      enforceSignedAssertions: true,
    },
    defaultReviewerNotes: "Verified SCIM-to-R22 ReBAC propagation and audit chain",
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes || "Verified SCIM-to-R22 ReBAC propagation and audit chain",
      simulateDegraded,
    }),
  },
  {
    id: "R04-F28",
    label: "LightRAG Multi-Hop Graph Enrichment",
    endpoint: "/api/v2/rj_interview/r42-lightrag-multi-hop-context-enrichment",
    sampleBody: {
      query: "distributed systems leadership and latency optimization",
      documents: [
        {
          id: "doc-resume-1",
          title: "Candidate Architecture Summary",
          text: "Led distributed caching rollout with PostgreSQL and Kafka, reducing P95 latency by 45%.",
        },
      ],
      maxHops: 2,
      topK: 6,
    },
    defaultReviewerNotes: "Expanded graph retrieval topK to 8.",
    patchBody: (row, _notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      topK: 8,
      simulateDegraded,
    }),
  },
  {
    id: "R04-F29",
    label: "Multilingual TTS & Voice Command",
    endpoint: "/api/v2/rj_interview/r02-multilingual-tts-r10-voice-command-mode",
    sampleBody: {
      interviewId: "int-batch6-demo",
      locale: "en",
      utteranceText: "Walk me through the architecture trade-offs in your most recent migration.",
      voiceCommandTranscript: "please repeat the question",
      codec: "opus",
      speakingRate: 1.0,
    },
    defaultReviewerNotes: "Adjusted speakingRate to 1.1x.",
    patchBody: (row, _notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      speakingRate: 1.1,
      simulateDegraded,
    }),
  },
  {
    id: "R04-F30",
    label: "Neural OCR & Attachment Ingestion",
    endpoint: "/api/v2/rj_interview/r34-neural-ocr-r43-attachment-ingestion",
    sampleBody: {
      attachmentName: "candidate-portfolio.pdf",
      mimeType: "application/pdf",
      pageCount: 2,
      rawText: "Principal Engineer Portfolio\nSystem Design Metrics: 99.99% availability across 3 regions.",
      layoutComplexity: "mixed",
      hasTables: true,
      tables: [
        {
          headers: ["Service", "P95 Latency"],
          rows: [["Edge Gateway", "42ms"]],
          page: 1,
        },
      ],
    },
    defaultReviewerNotes: "OCR extraction reviewed and approved",
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewNotes: notes || "OCR extraction reviewed and approved",
      simulateDegraded,
    }),
  },
];

export function Batch6StudioClient() {
  return (
    <InteractiveStudioConsole
      batchLabel="Batch 6 · Integrations (R04-F26–R04-F30)"
      title="Interview Studio — Enterprise Comms, SSO, GraphRAG, Voice & OCR (Batch 6)"
      subtitle="Authenticated CRUD control plane for R04-F26 through R04-F30 backed by Supabase PostgreSQL with RLS, CloudEvents 1.0, and optimistic locking."
      features={FEATURES}
    />
  );
}
