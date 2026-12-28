"use client";

import React from "react";
import {
  InteractiveStudioConsole,
  type StudioFeatureConfig,
} from "./interactive-studio-console";

const FEATURES: readonly StudioFeatureConfig[] = [
  {
    id: "R04-F76",
    label: "Internal Mobility & Skills Verification",
    endpoint: "/api/v2/rj_interview/internal-mobility-workforce-skills-verification",
    sampleBody: {},
    review: {
      description: "An independent administrator attests the assessment. The employee controls badge issuance and sharing. The named manager can only read an active shared badge.",
      fields: {
        employeeId: { label: "Employee UUID" }, manager: { label: "Manager administrator UUID" },
        assessment: { label: "Assessment revision UUID" },
        skillAssessments: { label: "Assessed skills", type: "json", hint: '[{"skillName":"SQL","verifiedScore":80,"targetThreshold":70}]' },
        openInternalRoles: { label: "Internal vacancies", type: "json", optional: true, hint: '[{"roleId":"data","requiredSkills":["SQL"]}]' },
      },
      actions: [
        { label: "Accept my badge", action: "accept", fields: {} },
        { label: "Share badge with my manager", action: "share", fields: {} },
        { label: "Stop manager sharing", action: "hide", fields: {} },
        { label: "Revoke badge", action: "revoke", fields: {} },
      ],
    },
  },
  {
    id: "R04-F77",
    label: "Enterprise MCP Server (P3/P7)",
    endpoint: "/api/v2/rj_interview/enterprise-assessment-mcp-server-p3-p7",
    sampleBody: {
      agentClientId: "P3_KESTREL_AGENT",
      oauthScope: "mcp:draft",
      toolName: "compile_rubric",
      toolArguments: { role: "Senior Go Backend Engineer", competencies: 5 },
      humanGateApproved: true,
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
    id: "R04-F78",
    label: "Longitudinal Talent-Graph Calibration",
    endpoint: "/api/v2/rj_interview/longitudinal-talent-graph-outcome-calibration",
    sampleBody: {},
    review: {
      description: "Compare consented, pseudonymous outcomes to a frozen baseline. Only aggregate results for at least 50 interviews are returned.",
      fields: {
        cohort: { label: "Cohort UUID" }, baselineRevision: { label: "Baseline revision UUID" },
        department: { label: "Department code", hint: "D followed by three digits" },
        geography: { label: "Region code", choices: ["APAC","EMEA","AMER"] },
        rubric: { label:"Dimension baselines",type:"json",optional:true,hint:'{"R001":{"mean":50,"sd":10}}' },
        baselineMean: { label: "Baseline mean", type: "number" }, baselineSD: { label: "Baseline standard deviation", type: "number" },
        observations: { label: "Consented observations", type: "json", hint: "Use a 64-character token, score, passed, exposures and consent. Optional vector uses R001 codes and questions uses Q0001 exposure counts." },
      },
      actions: [
        { label: "Import backfill", action: "backfill", fields: {
          revision: { label: "Feed revision", type: "number" }, baselineRevision: { label: "Baseline revision UUID" },
          observations: { label: "Updated observations", type: "json" },
        } },
        { label: "Exclude participant", action: "exclude", fields: { token: { label: "Subject token" } } },
      ],
    },
  },
  {
    id: "R04-F79",
    label: "Open-Weight AI & GPU Strategy",
    endpoint: "/api/v2/rj_interview/open-weight-ai-model-research-gpu-strategy",
    sampleBody: {
      strategyName: "Balanced-L40S-2026-Stack",
      deploymentTier: "BALANCED_L40S",
      availableVramGb: 96,
      monthlyTokensMillions: 250,
      fineTuningMethod: "QLORA",
      candidateModels: [
        {
          modelId: "Qwen3.5-9B",
          license: "APACHE_2_0",
          vramGbRequired: 12,
          estimatedCostPer1mTokUsd: 0.06,
          role: "DIALOGUE_SLM",
        },
        {
          modelId: "Qwen3-30B-A3B",
          license: "APACHE_2_0",
          vramGbRequired: 36,
          estimatedCostPer1mTokUsd: 0.16,
          role: "RUBRIC_REASONING",
        },
        {
          modelId: "Qwen3Guard-Stream",
          license: "APACHE_2_0",
          vramGbRequired: 8,
          estimatedCostPer1mTokUsd: 0.02,
          role: "SAFETY_GUARD",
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
    id: "R04-F80",
    label: "Autonomous NL AI Execution",
    endpoint: "/api/v2/rj_interview/autonomous-natural-language-ai-execution",
    sampleBody: {
      naturalLanguageBrief:
        "Screen 120 Senior Go backend applicants on distributed locking and Postgres indexing, probe their actual resume projects, and shortlist the top 10 with evidence timestamps.",
      targetRole: "Senior Go Backend Engineer",
      candidateCount: 120,
      maxMinutesPerInterview: 20,
      budgetCeilingUsd: 250,
      rubricApprovedByHiringManager: true,
      humanReviewRequiredForShortlist: true,
      proposedActions: [
        "compile_interview_rubric",
        "parse_candidate_resume",
        "launch_voice_relay_session",
        "score_competency_transcript",
        "sync_ats_scorecard",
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

export function Batch16StudioClient() {
  return (
    <InteractiveStudioConsole
      title="Internal Mobility, MCP & Autonomous AI"
      subtitle="Internal mobility badges, P3/P7 scoped MCP server, longitudinal talent-graph drift, open-weight GPU strategy, and HITL autonomous NL execution."
      batchLabel="Batch 16 · R04-F76 – R04-F80"
      features={FEATURES}
    />
  );
}
