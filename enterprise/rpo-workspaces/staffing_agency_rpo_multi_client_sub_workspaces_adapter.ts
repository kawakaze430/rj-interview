import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  RPO_WORKSPACE_TABLE_NAME,
  type CreateRpoClientWorkspaceParsed,
  type RpoClientWorkspacePayload,
} from "./staffing_agency_rpo_multi_client_sub_workspaces_schema";

export function createRpoWorkspaceSupabaseRepository(): CoreStateRepository<RpoClientWorkspacePayload> {
  return createSupabaseStateRepository<RpoClientWorkspacePayload>(RPO_WORKSPACE_TABLE_NAME);
}

export function buildRpoWorkspacePayload(
  input: CreateRpoClientWorkspaceParsed,
  tenantId: string,
  degradedMode: boolean,
): RpoClientWorkspacePayload {
  const subWorkspaceTenantKey = `${tenantId}::client::${input.clientSlug}`;
  const workspacePolicyDigestSha256 = computeSha256Hex({
    tenantId,
    agencyParentTenantId: input.agencyParentTenantId,
    subWorkspaceTenantKey,
    brandedPortalDomain: input.brandedPortalDomain.toLowerCase(),
    rubricPackKey: input.rubricPackKey,
    dataRetentionDays: input.dataRetentionDays,
    consolidatedBillingEnabled: input.consolidatedBillingEnabled,
  });

  return {
    agencyParentTenantId: input.agencyParentTenantId,
    clientSlug: input.clientSlug,
    clientDisplayName: input.clientDisplayName,
    subWorkspaceTenantKey,
    brandedPortalDomain: input.brandedPortalDomain.toLowerCase(),
    isolationMode: degradedMode ? "PARENT_SCOPED_FALLBACK" : "R22_RLS_HIERARCHY",
    rubricPackKey: input.rubricPackKey,
    dataRetentionDays: input.dataRetentionDays,
    consolidatedBillingEnabled: input.consolidatedBillingEnabled,
    crossClientVisibilityEnforcedZero: true,
    workspacePolicyDigestSha256,
    degradedMode,
    reviewerNotes: null,
  };
}
