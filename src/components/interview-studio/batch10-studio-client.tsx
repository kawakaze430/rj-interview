"use client";

import React from "react";
import {
  InteractiveStudioConsole,
  type StudioFeatureConfig,
} from "./interactive-studio-console";

const FEATURES: readonly StudioFeatureConfig[] = [
  {
    id: "R04-F46",
    label: "DevOps / K8s / Terraform Sandbox",
    endpoint: "/api/v2/rj_interview/devops-k8s-terraform-live-sandbox",
    sampleBody: {
      candidateSessionId: "sess-k8s-01",
      clusterProfile: "K3S_SINGLE_NODE",
      k3sReadyMs: 5800,
      networkIsolated: true,
      terraformDriftCount: 0,
      checks: [
        { checkId: "pod-crashloop", category: "KUBECTL_FIX", passed: true, severity: "CRITICAL" },
        { checkId: "iam-policy", category: "IAM_LEAST_PRIVILEGE", passed: true, severity: "HIGH" },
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
    id: "R04-F47",
    label: "Data Science & ML Notebook Harness",
    endpoint: "/api/v2/rj_interview/data-science-ml-notebook-evaluation-harness",
    sampleBody: {
      candidateSessionId: "sess-ml-01",
      notebookRuntime: "JUPYTER",
      deterministicSeed: 42,
      featureColumnsUsed: ["tenure_months", "monthly_usage"],
      holdoutPredictions: [
        { yTrue: 1, yPred: 0.92 },
        { yTrue: 0, yPred: 0.14 },
        { yTrue: 1, yPred: 0.85 },
        { yTrue: 0, yPred: 0.22 },
      ],
      sqlQueriesPassed: 3,
      sqlQueriesTotal: 3,
    },
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes,
      simulateDegraded,
    }),
  },
  {
    id: "R04-F48",
    label: "Frontend UI & A11y Visual-Diff Grader",
    endpoint: "/api/v2/rj_interview/frontend-ui-accessibility-visual-diff-grader",
    sampleBody: {
      candidateSessionId: "sess-fe-01",
      framework: "REACT",
      viewportResults: [
        { viewport: "mobile_375", ssimScore: 0.96, horizontalOverflowPx: 0 },
        { viewport: "desktop_1440", ssimScore: 0.98, horizontalOverflowPx: 0 },
      ],
      playwrightAssertions: [
        { assertionName: "modal-focus-trap", passed: true, durationMs: 420 },
        { assertionName: "keyboard-submit", passed: true, durationMs: 310 },
      ],
      axeViolations: [],
    },
    patchBody: (row, notes, simulateDegraded) => ({
      id: row.id,
      expectedVersion: row.version,
      reviewerNotes: notes,
      simulateDegraded,
    }),
  },
  {
    id: "R04-F49",
    label: "Question-Bank Leak Radar & Polymorphic",
    endpoint: "/api/v2/rj_interview/question-bank-leak-radar-polymorphic-generator",
    sampleBody: {
      sourceQuestionId: "q-rate-limiter-01",
      sourceIrtDifficulty: 0.65,
      leakSimilarityScore: 0.88,
      detectedLeakSources: ["public-gist-mirror"],
      targetDomain: "FINTECH",
      variants: [
        {
          variantCode: "var-fintech-01",
          variantIrtDifficulty: 0.67,
          referenceSolutionPassed: true,
          edgeCaseTestsPassed: true,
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
    id: "R04-F50",
    label: "Human Interviewer Coaching Analytics",
    endpoint: "/api/v2/rj_interview/human-interviewer-quality-coaching-analytics",
    sampleBody: {},
    review: {
      description: "Review your own interview. Only your private digest is stored. Check the classifier source and elapsed time before relying on alerts. Withdraw consent to erase its contents.",
      fields: {
        interviewSessionId: { label: "Session reference" },
        expectedRubricDimensions: { label: "Rubric dimensions", type: "lines", hint: "One dimension per line" },
        turns: { label: "Diarized transcript", type: "json", hint: '[{"turnId":"1","speaker":"INTERVIEWER","durationSec":8,"utterance":"What changed?","rubricDimensionTag":"impact"}]' },
        consent: { label: "I have permission to process this transcript", type: "check" },
      },
      actions: [
        { label: "Save private note", action: "note", fields: { reviewerNotes: { label: "My coaching notes", type: "text" } } },
        { label: "Withdraw and erase digest", action: "withdraw", fields: {} },
      ],
    },
  },
];

export function Batch10StudioClient() {
  return (
    <InteractiveStudioConsole
      title='Technical Enablement & Quality'
      subtitle='DevOps/K8s sandboxes, ML notebook evaluation, frontend A11y grading, question leak radar, and interviewer coaching.'
      batchLabel='Batch 10 · R04-F46 – R04-F50'
      features={FEATURES}
    />
  );
}
