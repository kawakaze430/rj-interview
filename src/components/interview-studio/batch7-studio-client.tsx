"use client";

import {
  InteractiveStudioConsole,
  type StudioFeatureConfig,
} from "./interactive-studio-console";

const FEATURES: readonly StudioFeatureConfig[] = [
  {
    id: "R04-F31",
    label: "Air-Gapped Sovereign Docker/Helm",
    endpoint: "/api/v2/rj_interview/air-gapped-sovereign-docker-helm-bundle",
    sampleBody: {
      releaseVersion: "v2.5.0-sovereign",
      clusterRegion: "eu-central-airgap-1",
      topology: "AIR_GAPPED_HELM",
      helmChartVersion: "2.5.0",
      gitOpsCommitSha: "c53998d",
      airGappedEgressBlocked: true,
      imagePins: [
        {
          component: "web",
          repository: "registry.local/rj-interview-web",
          tag: "2.5.0",
          sha256Digest: `sha256:${"a".repeat(64)}`,
        },
      ],
      estimatedColdBootSeconds: 45,
    },
    defaultReviewerNotes: "Verified OCI digest pins and GitOps reconciliation",
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes || "Verified OCI digest pins and GitOps reconciliation",
      simulateDegraded,
    }),
  },
  {
    id: "R04-F32",
    label: "Sandboxed Plugin & Hook Runtime",
    endpoint: "/api/v2/rj_interview/sandboxed-plugin-marketplace-hook-runtime",
    sampleBody: {
      pluginSlug: "rubric-notifier",
      pluginVersion: "1.2.0",
      hookTrigger: "ON_RUBRIC_SCORED",
      requestedCapabilities: ["read:rubric", "emit:webhook"],
      memoryLimitMb: 64,
      timeoutMs: 500,
    },
    defaultReviewerNotes: "Capability manifest reviewed from Platform Console",
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes || "Capability manifest reviewed from Platform Console",
      simulateDegraded,
    }),
  },
  {
    id: "R04-F33",
    label: "Full i18n, RTL & Compliance Pack",
    endpoint: "/api/v2/rj_interview/full-i18n-rtl-regional-compliance-pack",
    sampleBody: {
      locale: "ar",
      messages: {
        "interview.welcome": "مرحباً {candidateName} في جلسة المقابلة",
        "interview.timer": "الوقت المتبقي: {minutes} دقيقة",
      },
      complianceFrameworks: ["GDPR", "DPDP"],
    },
    defaultReviewerNotes: "RTL ICU bundle verified under 15KB gzip SLA",
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes || "RTL ICU bundle verified under 15KB gzip SLA",
      simulateDegraded,
    }),
  },
  {
    id: "R04-F34",
    label: "Offline-First PWA & Push Alerts",
    endpoint: "/api/v2/rj_interview/offline-first-responsive-pwa-push-alerts",
    sampleBody: {
      deviceId: "pwa-device-01",
      storageEngine: "OPFS",
      lastSyncedSeq: 10,
      pendingMutations: [
        {
          mutationId: "mut-101",
          entityType: "rubric_note",
          op: "UPSERT",
          clientClock: 11,
          payloadChecksum: "sha256-sample",
        },
      ],
      lighthousePwaScore: 98,
    },
    defaultReviewerNotes: "Updated lighthousePwaScore to 99.",
    patchBody: (row, _notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      lighthousePwaScore: 99,
      simulateDegraded,
    }),
  },
  {
    id: "R04-F35",
    label: "Self-Optimizing Agent v2",
    endpoint: "/api/v2/rj_interview/self-optimizing-autonomous-domain-agent-v2",
    sampleBody: {
      goal: "Calibrate STAR rubric follow-up questions",
      maxSteps: 6,
      nodes: [
        { id: "n1", kind: "PLAN", label: "Analyze candidate transcript", dependsOn: [] },
        { id: "n2", kind: "ACT", label: "Generate probing question", dependsOn: ["n1"] },
        { id: "n3", kind: "REFLECT", label: "Score rubric coverage", dependsOn: ["n2"] },
      ],
      rewardSignal: 0.92,
    },
    defaultReviewerNotes: "Bounded ReAct DAG run audited",
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes || "Bounded ReAct DAG run audited",
      simulateDegraded,
    }),
  },
];

export function Batch7StudioClient() {
  return (
    <InteractiveStudioConsole
      batchLabel="Batch 7 · Ecosystem (R04-F31–R04-F35)"
      title="Interview Studio — Sovereign Deploy, Plugins, i18n, PWA & Agent v2 (Batch 7)"
      subtitle="Authenticated CRUD control plane for R04-F31 through R04-F35 backed by Supabase PostgreSQL with RLS, CloudEvents 1.0, and optimistic locking."
      features={FEATURES}
    />
  );
}
