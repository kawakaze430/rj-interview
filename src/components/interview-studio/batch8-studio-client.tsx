"use client";

import React from "react";
import {
  InteractiveStudioConsole,
  type StudioFeatureConfig,
} from "./interactive-studio-console";

const FEATURES: readonly StudioFeatureConfig[] = [
  {
    id: "R04-F36",
    label: "Active-Active Multi-Region Geo",
    endpoint: "/api/v2/rj_interview/active-active-multi-region-geo-replication",
    sampleBody: {
      homeRegion: "eu-central-1",
      replicaRegions: ["us-east-1", "ap-south-1", "eu-central-1"],
      topology: "ACTIVE_ACTIVE_CRDT",
      geoDnsDomain: "geo.vitatalent.dev",
      dataResidencyPinned: true,
      regionProbes: [
        { region: "eu-central-1", ttfbMs: 28, healthy: true, replicationLagMs: 10 },
        { region: "us-east-1", ttfbMs: 42, healthy: true, replicationLagMs: 18 },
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
    id: "R04-F37",
    label: "Cross-Org Federation & Marketplace",
    endpoint: "/api/v2/rj_interview/cross-org-federated-sharing-data-marketplace",
    sampleBody: {
      peerOrgId: "org-partner-acme",
      peerDomain: "acme.example.com",
      trustTier: "BILATERAL_VERIFIED",
      localOfferedCapabilities: ["share:rubric_template", "share:anonymized_benchmarks"],
      peerRequestedCapabilities: ["share:rubric_template", "share:anonymized_benchmarks"],
      blindPiiRedactionEnforced: true,
    },
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes,
      simulateDegraded,
    }),
  },
  {
    id: "R04-F38",
    label: "Standalone Web App Bootstrap",
    endpoint: "/api/v2/session/bootstrap",
    sampleBody: {
      activeRoute: "/lobby",
      theme: "system",
      commandPaletteEnabled: true,
      onboardingCompletedSteps: ["workspace_profile", "configure_rubric"],
      featureFlags: { live_rubric_v2: true },
      coreWebVitals: { lcpMs: 740, cls: 0.01, inpMs: 40 },
      wcagCriticalViolations: 0,
    },
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes,
      simulateDegraded,
    }),
  },
  {
    id: "R04-F39",
    label: "Standalone Desktop Sync Worker",
    endpoint: "/api/v2/rj_interview/standalone-desktop-application",
    sampleBody: {
      deviceId: "tauri-macbook-01",
      osPlatform: "macos",
      appVersion: "2.0.0",
      lastSeq: 5,
      pendingOps: [
        {
          opId: "op-100",
          tableName: "rubric_notes",
          action: "INSERT",
          localClock: 6,
          checksumSha256: "a".repeat(64),
        },
      ],
      airGappedKioskMode: false,
      sqlCipherEncrypted: true,
      coldLaunchMs: 820,
      idleRamMb: 124,
    },
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes,
      simulateDegraded,
    }),
  },
  {
    id: "R04-F40",
    label: "Final P7 Platform Integration",
    endpoint: "/api/v2/rj_interview/final-platform-integration",
    sampleBody: {
      platformId: "P7_VITATALENT",
      participatingRepos: ["R04", "R06", "R19"],
      workflowTrack: "TALENT_TRACK",
      oidcIssuer: "https://auth.vitatalent.dev",
    },
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes,
      simulateDegraded,
    }),
  },
];

export function Batch8StudioClient() {
  return (
    <InteractiveStudioConsole
      title='Enterprise Scale & Federation'
      subtitle='Multi-region geo-replication, cross-org federation, web/desktop standalone runtimes, and final platform integration.'
      batchLabel='Batch 8 · R04-F36 – R04-F40'
      features={FEATURES}
    />
  );
}
