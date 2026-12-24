import { z } from "zod";
import type { CoreStateRow } from "../../core/shared/production_kernel";

export const RPO_WORKSPACE_FEATURE_ID = "R04-F61" as const;
export const RPO_WORKSPACE_EVENT_TYPE =
  "com.vitatalent.r04.staffing_agency_rpo_multi_client_sub_workspaces.v1" as const;
export const RPO_WORKSPACE_EVENT_SOURCE =
  "/api/v2/rj_interview/staffing-agency-rpo-multi-client-sub-workspaces" as const;
export const RPO_WORKSPACE_TABLE_NAME = "rj_interview_rpo_client_workspaces_f61" as const;

export const CreateRpoClientWorkspaceSchema = z.object({
  agencyParentTenantId: z.string().trim().min(1).max(128),
  clientSlug: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(/^[a-z0-9-]+$/, "clientSlug must be lowercase alphanumeric with hyphens"),
  clientDisplayName: z.string().trim().min(2).max(120),
  brandedPortalDomain: z.string().trim().min(3).max(160),
  rubricPackKey: z.string().trim().min(1).max(120),
  dataRetentionDays: z.number().int().min(30).max(2555).default(365),
  consolidatedBillingEnabled: z.boolean().default(true),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateRpoClientWorkspaceSchema = z.object({
  id: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  dataRetentionDays: z.number().int().min(30).max(2555).optional(),
  rubricPackKey: z.string().trim().min(1).max(120).optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteRpoClientWorkspaceSchema = z.object({
  id: z.string().uuid(),
});

export type CreateRpoClientWorkspaceInput = z.input<typeof CreateRpoClientWorkspaceSchema>;
export type CreateRpoClientWorkspaceParsed = z.output<typeof CreateRpoClientWorkspaceSchema>;

export interface RpoClientWorkspacePayload {
  agencyParentTenantId: string;
  clientSlug: string;
  clientDisplayName: string;
  subWorkspaceTenantKey: string;
  brandedPortalDomain: string;
  isolationMode: "R22_RLS_HIERARCHY" | "PARENT_SCOPED_FALLBACK";
  rubricPackKey: string;
  dataRetentionDays: number;
  consolidatedBillingEnabled: boolean;
  crossClientVisibilityEnforcedZero: true;
  workspacePolicyDigestSha256: string;
  degradedMode: boolean;
  reviewerNotes: string | null;
}

export type RpoClientWorkspaceRow = CoreStateRow<RpoClientWorkspacePayload>;
