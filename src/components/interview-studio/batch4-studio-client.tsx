"use client";

import {
  InteractiveStudioConsole,
  type StudioFeatureConfig,
} from "./interactive-studio-console";

const FEATURES: readonly StudioFeatureConfig[] = [
  {
    id: "R04-F16",
    label: "Frozen v1.0 OpenAPI/gRPC SDKs",
    endpoint: "/api/v2/rj_interview/frozen-v1-0-openapi-grpc-typed-client-sdks",
    sampleBody: {
      grantName: "Enterprise Partner SDK",
      contractVersion: "v1.0.0",
      targetLanguages: ["typescript", "python"],
      scopes: ["interviews:read", "sessions:read"],
      endpointPaths: ["/api/v1/interviews", "/api/v1/sessions"],
    },
    defaultReviewerNotes: "Verified frozen v1.0 SDK contract grant.",
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes || "Verified frozen v1.0 SDK contract grant.",
      simulateDegraded,
    }),
  },
  {
    id: "R04-F17",
    label: "Partitioning & Backup Catalog",
    endpoint: "/api/v2/rj_interview/postgres-object-store-partitioning-backup",
    sampleBody: {
      catalogName: "primary-sessions-2026q4",
      bucketCount: 16,
      retentionDays: 365,
    },
    defaultReviewerNotes: "Backup catalog retention verified.",
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes || "Backup catalog retention verified.",
      simulateDegraded,
    }),
  },
  {
    id: "R04-F18",
    label: "Zero-Knowledge E2EE Vault",
    endpoint: "/api/v2/rj_interview/r08-zero-knowledge-e2ee-sensitive-vault-mode",
    sampleBody: {
      vaultLabel: "candidate-nda-bundle",
      sensitivity: "RESTRICTED",
      plaintextPayload: "Confidential executive rubric payload",
      allowedPrincipals: ["hiring-lead"],
      keyPassphrase: "prod-vault-passphrase-2026-secure",
    },
    defaultReviewerNotes: "Verified E2EE vault envelope and ReBAC SLA.",
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes || "Verified E2EE vault envelope and ReBAC SLA.",
      simulateDegraded,
    }),
  },
  {
    id: "R04-F19",
    label: "Importer & Interactive Templates",
    endpoint: "/api/v2/rj_interview/zero-friction-importer-interactive-templates",
    sampleBody: {
      templateName: "Senior Backend Loop",
      roleTitle: "Senior Backend Engineer",
      preset: "backend_distributed_systems",
      sourceFormat: "json",
      importContent: JSON.stringify([{ prompt: "Design a bounded queue." }]),
      initialStage: "DRAFT",
    },
    defaultReviewerNotes: "Advance template stage to VALIDATED.",
    patchBody: (row, _notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      targetStage: "VALIDATED",
      simulateDegraded,
    }),
  },
  {
    id: "R04-F20",
    label: "Billing & Usage Entitlements",
    endpoint: "/api/v2/rj_interview/stripe-usage-metering-self-serve-billing",
    sampleBody: {
      action: "record_usage",
      planTier: "PRO",
      subscriptionStatus: "active",
      billingWindowStart: "2026-12-01T00:00:00Z",
      billingWindowEnd: "2026-12-31T23:59:59Z",
      usageEvents: [
        {
          eventId: "evt-studio-001",
          metricKey: "interview_minutes",
          units: 1200,
          occurredAt: "2026-12-15T12:00:00Z",
        },
      ],
      requestedFeature: "core:ai_rubric",
    },
    defaultReviewerNotes: "Verified metered usage window and entitlement check.",
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      planTier: "PRO",
      simulateDegraded,
      metadata: {
        reviewerNotes: notes || "Verified metered usage window and entitlement check.",
      },
    }),
  },
];

export function Batch4StudioClient() {
  return (
    <InteractiveStudioConsole
      batchLabel="Batch 4 · Platform (R04-F16–R04-F20)"
      title="Enterprise Platform Studio (Batch 4: F16–F20)"
      subtitle="Manage OpenAPI/gRPC SDK grants, storage partitions, E2EE vault envelopes, onboarding templates, and billing entitlements."
      features={FEATURES}
    />
  );
}
