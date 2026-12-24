import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const SOVEREIGN_FEATURE_ID = "R04-F31" as const;
export const SOVEREIGN_EVENT_TYPE =
  "com.vitatalent.r04.air_gapped_sovereign_docker_helm_bundle.v1" as const;
export const SOVEREIGN_EVENT_SOURCE =
  "/api/v2/rj_interview/air-gapped-sovereign-docker-helm-bundle" as const;
export const SOVEREIGN_TABLE_NAME = "rj_interview_deployment_release_meta_f31" as const;
export const COLD_CLUSTER_BOOT_SLA_SECONDS = 90;

export const DeploymentTopologySchema = z.enum([
  "AIR_GAPPED_HELM",
  "SOVEREIGN_DOCKER_COMPOSE",
  "MULTI_AZ_K8S",
]);

export const OciImagePinSchema = z.object({
  component: z.string().trim().min(1).max(80),
  repository: z.string().trim().min(3).max(200),
  tag: z.string().trim().min(1).max(64),
  sha256Digest: z.string().regex(/^sha256:[a-f0-9]{64}$/i),
});

export const CreateSovereignReleaseSchema = z.object({
  releaseVersion: z.string().trim().min(3).max(64),
  clusterRegion: z.string().trim().min(2).max(64),
  topology: DeploymentTopologySchema.default("AIR_GAPPED_HELM"),
  helmChartVersion: z.string().trim().min(3).max(64).default("1.0.0"),
  gitOpsCommitSha: z.string().regex(/^[a-f0-9]{7,40}$/i),
  airGappedEgressBlocked: z.boolean().default(true),
  imagePins: z.array(OciImagePinSchema).min(1).max(32),
  estimatedColdBootSeconds: z.number().min(1).max(600).default(48),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateSovereignReleaseSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  gitOpsCommitSha: z.string().regex(/^[a-f0-9]{7,40}$/i).optional(),
  estimatedColdBootSeconds: z.number().min(1).max(600).optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteSovereignReleaseSchema = z.object({
  id: z.string().uuid(),
});

export type DeploymentTopology = z.infer<typeof DeploymentTopologySchema>;
export type OciImagePin = z.infer<typeof OciImagePinSchema>;
export type CreateSovereignReleaseInput = z.input<typeof CreateSovereignReleaseSchema>;
export type CreateSovereignReleaseParsed = z.output<typeof CreateSovereignReleaseSchema>;

export interface SovereignReleasePayload {
  releaseVersion: string;
  clusterRegion: string;
  topology: DeploymentTopology;
  helmChartVersion: string;
  gitOpsCommitSha: string;
  airGappedEgressBlocked: boolean;
  reconciliationState: "RECONCILED" | "DRIFT_FALLBACK_FROZEN";
  pinnedImageCount: number;
  imagePins: OciImagePin[];
  bundleManifestDigestSha256: string;
  estimatedColdBootSeconds: number;
  withinColdBootSla: boolean;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type SovereignReleaseRow = CoreStateRow<SovereignReleasePayload>;
