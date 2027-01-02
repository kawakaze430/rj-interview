import type {
  CoreExecutionStatus,
  CoreStateRepository,
  CoreStateRow,
  UsageLedgerEntry,
} from "./production_kernel";
import { DomainError, computeSha256Hex } from "./production_kernel";

export const CORE_STATE_TABLES = [
  "rj_interview_core_f01_state_f01",
  "rj_interview_core_f02_state_f02",
  "rj_interview_core_f03_state_f03",
  "rj_interview_core_f04_state_f04",
  "rj_interview_core_f05_state_f05",
  "rj_interview_core_f06_state_f06",
  "rj_interview_core_f07_state_f07",
  "rj_interview_core_f08_state_f08",
  "rj_interview_reliability_incidents_f09",
  "rj_interview_ai_routing_traces_f10",
  "rj_interview_telemetry_slo_windows_f11",
  "rj_interview_mcp_tool_invocations_f12",
  "rj_interview_cloudevents_outbox_f13",
  "rj_interview_search_sync_checkpoints_f14",
  "rj_interview_ci_quality_snapshots_f15",
  "rj_interview_api_key_grants_f16",
  "rj_interview_storage_partition_catalog_f17",
  "rj_interview_security_audit_ledger_f18",
  "rj_interview_onboarding_progress_f19",
  "rj_interview_billing_entitlements_f20",
  "rj_interview_perf_benchmark_runs_f21",
  "rj_interview_collab_crdt_snapshots_f22",
  "rj_interview_report_schedules_f23",
  "rj_interview_document_export_jobs_f24",
  "rj_interview_experiment_assignments_f25",
  "rj_interview_comms_delivery_log_f26",
  "rj_interview_enterprise_scim_sync_f27",
  "rj_interview_graph_sync_entities_f28",
  "rj_interview_audio_media_sessions_f29",
  "rj_interview_ocr_extraction_jobs_f30",
  "rj_interview_deployment_release_meta_f31",
  "rj_interview_installed_extensions_f32",
  "rj_interview_i18n_override_bundles_f33",
  "rj_interview_mobile_sync_cursors_f34",
  "rj_interview_autonomous_agent_runs_f35",
  "rj_interview_regional_shard_directory_f36",
  "rj_interview_ecosystem_federation_links_f37",
  "rj_interview_web_workspace_sessions_f38",
  "rj_interview_desktop_sync_state_f39",
  "rj_interview_platform_integration_bindings_f40",
  "rj_interview_incident_response_labs_f41",
  "rj_interview_ai_pair_programming_f42",
  "rj_interview_panel_load_balancer_f43",
  "rj_interview_calibration_consensus_f44",
  "rj_interview_bias_audit_runs_f45",
  "rj_interview_devops_k8s_sandboxes_f46",
  "rj_interview_ml_notebook_evals_f47",
  "rj_interview_frontend_a11y_graders_f48",
  "rj_interview_leak_radar_variants_f49",
  "rj_interview_interviewer_coaching_f50",
  "rj_interview_signal_contradictions_f51",
  "rj_interview_appsec_assessments_f52",
  "rj_interview_exec_pm_case_rooms_f53",
  "rj_interview_pack_governance_f54",
  "rj_interview_liveness_id_checks_f55",
  "rj_interview_low_bw_recovery_f56",
  "rj_interview_predictive_validity_f57",
  "rj_interview_career_ladder_maps_f58",
  "rj_interview_db_query_plan_labs_f59",
  "rj_interview_silver_medalist_pools_f60",
  "rj_interview_rpo_client_workspaces_f61",
  "rj_interview_reference_checks_f62",
  "rj_interview_embedded_firmware_labs_f63",
  "rj_interview_cefr_evaluations_f64",
  "rj_interview_shadow_calibration_f65",
  "rj_interview_keystroke_forensics_f66",
  "rj_interview_irt_adaptive_tests_f67",
  "rj_interview_regional_pinning_f68",
  "rj_interview_cx_deescalation_sims_f69",
  "rj_interview_accommodations_r18_f70",
  "rj_interview_blind_score_lock_f71",
  "rj_interview_api_design_studio_f72",
  "rj_interview_zero_training_vault_f73",
  "rj_interview_pstn_whatsapp_screening_f74",
  "rj_interview_candidate_nps_diagnostics_f75",
  "rj_interview_internal_mobility_skills_f76",
  "rj_interview_enterprise_mcp_server_f77",
  "rj_interview_longitudinal_talent_graph_f78",
  "rj_interview_open_weight_model_strategy_f79",
  "rj_interview_autonomous_nl_execution_f80",
] as const;

export type CoreStateTableName = (typeof CORE_STATE_TABLES)[number];

export function activityTable(feature: string): CoreStateTableName | null {
  if (!/^R04-F[0-9]{2}$/.test(feature)) return null;
  return CORE_STATE_TABLES[Number(feature.slice(-2)) - 1] ?? null;
}

export type ActivityRow = Pick<CoreStateRow, "id" | "status" | "version" | "updated_at">;

/** Never use a service key to read a user's activity. RLS checks auth.uid() and current membership. */
export async function listPersonalActivity(
  table: CoreStateTableName,
  principal: { tenantId: string; actorId: string },
  jwt: string,
): Promise<ActivityRow[]> {
  const url = process.env.SUPABASE_URL;
  const anon = process.env.SUPABASE_ANON_KEY;
  if (!jwt.trim() || !url || !anon || anon === process.env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new DomainError("ACTIVITY_UNAVAILABLE", "Authenticated activity is unavailable.", 503);
  }
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient(url, anon, { accessToken: async () => jwt });
  const { data, error } = await client.from(table)
    .select("id,status,version,updated_at")
    .eq("tenant_id", principal.tenantId).eq("actor_id", principal.actorId)
    .order("updated_at", { ascending: false }).order("id", { ascending: false }).limit(50);
  if (error || !Array.isArray(data)) {
    if (error?.code === "PGRST301" || error?.code === "PGRST303") {
      throw new DomainError("UNAUTHORIZED", "Sign in again to view activity.", 401);
    }
    throw new DomainError("ACTIVITY_UNAVAILABLE", "Could not load personal activity.", 503);
  }
  return data;
}

function publicRow<T>(row: CoreStateRow<T> & { create_request_fingerprint?: string }): CoreStateRow<T> {
  const result = { ...row };
  delete result.create_request_fingerprint;
  return result;
}

/** @deprecated Use CoreStateTableName for Batch 2+ tables. */
export type Batch1TableName = CoreStateTableName;

export type AtomicUsageStateTable = CoreStateTableName;

export interface AtomicUsageStateRepository<TPayload> extends CoreStateRepository<TPayload> {
  /** Caller supplies the fingerprint of the original validated create request. */
  insertWithUsage(
    input: Parameters<CoreStateRepository<TPayload>["insert"]>[0],
    usage: { units: number; eventType: string; requestFingerprint: string },
  ): Promise<{ row: CoreStateRow<TPayload>; replayed: boolean }>;
}

export class SupabaseCoreStateRepository<TPayload = Record<string, unknown>>
  implements CoreStateRepository<TPayload>
{
  constructor(private readonly tableName: CoreStateTableName) {}

  private async getClient() {
    const { supabaseAdmin } = await import("@/lib/supabase/admin");
    return supabaseAdmin;
  }

  async findByIdempotencyKey(
    tenantId: string,
    idempotencyKey: string,
  ): Promise<CoreStateRow<TPayload> | null> {
    const client = await this.getClient();
    const { data, error } = await client
      .from(this.tableName)
      .select("*")
      .eq("tenant_id", tenantId)
      .eq("idempotency_key", idempotencyKey)
      .maybeSingle();

    if (error) {
      throw new DomainError("DB_READ_FAILED", "State storage operation failed.", 500);
    }
    return data ? publicRow<TPayload>(data) : null;
  }

  async findById(
    tenantId: string,
    id: string,
  ): Promise<CoreStateRow<TPayload> | null> {
    const client = await this.getClient();
    const { data, error } = await client
      .from(this.tableName)
      .select("*")
      .eq("tenant_id", tenantId)
      .eq("id", id)
      .maybeSingle();

    if (error) {
      throw new DomainError("DB_READ_FAILED", "State storage operation failed.", 500);
    }
    return data ? publicRow<TPayload>(data) : null;
  }

  async listByTenant(
    tenantId: string,
    limit = 50,
    options?: { status?: CoreExecutionStatus; search?: string },
  ): Promise<CoreStateRow<TPayload>[]> {
    const client = await this.getClient();
    const cappedLimit = Math.min(Math.max(1, limit), 100);
    const search = options?.search?.trim();
    if (search) {
      const { data, error } = await client.rpc("rj_interview_core_state_search", {
        p_table_name: this.tableName,
        p_tenant_id: tenantId,
        p_status: options?.status ?? null,
        p_search: search,
        p_limit: cappedLimit,
      });

      if (error || !Array.isArray(data)) {
        throw new DomainError("DB_READ_FAILED", "Invalid state search result.", 500);
      }
      return data.map((row) => publicRow<TPayload>(row));
    }

    let query = client
      .from(this.tableName)
      .select("*")
      .eq("tenant_id", tenantId);

    if (options?.status) {
      query = query.eq("status", options.status);
    }

    const { data, error } = await query
      .order("updated_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(cappedLimit);

    if (error) {
      throw new DomainError("DB_READ_FAILED", "State storage operation failed.", 500);
    }
    return (data ?? []).map((row) => publicRow<TPayload>(row));
  }

  async insert(input: {
    id: string;
    tenant_id: string;
    actor_id: string;
    idempotency_key: string;
    status: CoreExecutionStatus;
    payload_json: TPayload;
    audit_checksum: string;
  }): Promise<CoreStateRow<TPayload>> {
    const client = await this.getClient();
    const now = new Date().toISOString();
    const feature = this.tableName.slice(-2);
    const fingerprint = computeSha256Hex({
      actor: input.actor_id, status: input.status, payload: input.payload_json,
    });
    const { data, error } = await client
      .from(this.tableName)
      .insert({
        id: input.id,
        ...(Number(feature) >= 71 ? { feature_id: "R04-F" + feature } : {}),
        create_request_fingerprint: fingerprint,
        tenant_id: input.tenant_id,
        actor_id: input.actor_id,
        idempotency_key: input.idempotency_key,
        status: input.status,
        version: 1,
        payload_json: input.payload_json,
        audit_checksum: input.audit_checksum,
        created_at: now,
        updated_at: now,
      })
      .select("*")
      .single();

    if (error?.code === "23505") {
      // A primary-key collision alone never authorizes returning another actor's row.
      const winner = await client.from(this.tableName).select("*")
        .eq("tenant_id", input.tenant_id).eq("actor_id", input.actor_id)
        .eq("idempotency_key", input.idempotency_key).maybeSingle();
      if (winner.error) throw new DomainError("DB_READ_FAILED", "Could not verify retry.", 503);
      if (winner.data?.create_request_fingerprint !== fingerprint) {
        throw new DomainError("IDEMPOTENCY_CONFLICT", "Create request could not be matched.", 409);
      }
      return publicRow<TPayload>(winner.data);
    }
    if (error || !data) {
      throw new DomainError("DB_WRITE_FAILED", "Failed to insert state row.", 500);
    }
    return publicRow<TPayload>(data);
  }

  async insertWithUsage(
    input: Parameters<CoreStateRepository<TPayload>["insert"]>[0],
    usage: { units: number; eventType: string; requestFingerprint: string },
  ): Promise<{ row: CoreStateRow<TPayload>; replayed: boolean }> {
    const client = await this.getClient();
    const { data, error } = await client.rpc("rj_interview_core_insert_with_usage", {
      p_table_name: this.tableName,
      p_state: input,
      p_units: usage.units,
      p_event_type: usage.eventType,
      p_request_fingerprint: usage.requestFingerprint,
    });

    if (error?.code === "42501") {
      throw new DomainError("FORBIDDEN", "Workspace write permission required.", 403);
    }
    if (error?.code === "P0409" || error?.code === "23505") {
      throw new DomainError("IDEMPOTENCY_CONFLICT", "Idempotency key belongs to a different or unverifiable request.", 409);
    }
    if (error || !data || typeof data.replayed !== "boolean" || !data.row?.id) {
      throw new DomainError("DB_WRITE_FAILED", "Could not save state and usage together.", 500);
    }
    return { row: publicRow<TPayload>(data.row), replayed: data.replayed };
  }

  async updateWithOptimisticLock(input: {
    tenantId: string;
    id: string;
    expectedVersion: number;
    status: CoreExecutionStatus;
    payload_json: TPayload;
    audit_checksum: string;
  }): Promise<CoreStateRow<TPayload> | null> {
    const client = await this.getClient();
    const { data, error } = await client
      .from(this.tableName)
      .update({
        status: input.status,
        version: input.expectedVersion + 1,
        payload_json: input.payload_json,
        audit_checksum: input.audit_checksum,
        updated_at: new Date().toISOString(),
      })
      .eq("tenant_id", input.tenantId)
      .eq("id", input.id)
      .eq("version", input.expectedVersion)
      .select("*")
      .maybeSingle();

    if (error) {
      throw new DomainError("DB_UPDATE_FAILED", "State storage operation failed.", 500);
    }
    return data ? publicRow<TPayload>(data) : null;
  }

  async deleteById(tenantId: string, id: string): Promise<boolean> {
    const client = await this.getClient();
    const { data, error } = await client
      .from(this.tableName)
      .delete()
      .eq("tenant_id", tenantId)
      .eq("id", id)
      .select("id");

    if (error) {
      throw new DomainError("DB_DELETE_FAILED", "State storage operation failed.", 500);
    }
    return Array.isArray(data) && data.length > 0;
  }

  async recordUsage(
    entry: Omit<UsageLedgerEntry, "id" | "created_at">,
  ): Promise<void> {
    const client = await this.getClient();
    const { error } = await client
      .from("rj_interview_core_usage_ledger")
      .insert({
        tenant_id: entry.tenant_id,
        actor_id: entry.actor_id,
        feature_id: entry.feature_id,
        ...(Number(this.tableName.slice(-2)) >= 71
          ? { external_resource_id: entry.resource_id }
          : { resource_id: entry.resource_id }),
        units_consumed: entry.units_consumed,
        event_type: entry.event_type,
        audit_checksum: entry.audit_checksum,
      });

    if (error) {
      throw new DomainError("DB_LEDGER_WRITE_FAILED", "State storage operation failed.", 500);
    }
  }

  async getTotalConsumedUnits(
    tenantId: string,
    featureId: string,
  ): Promise<number> {
    const client = await this.getClient();
    const { data, error } = await client.rpc("rj_interview_core_usage_total", {
      p_tenant_id: tenantId,
      p_feature_id: featureId,
    });

    if (error) {
      throw new DomainError("DB_LEDGER_READ_FAILED", "State storage operation failed.", 500);
    }

    if (typeof data !== "string" || !/^\d+$/.test(data) || !Number.isSafeInteger(Number(data))) {
      throw new DomainError("DB_LEDGER_TOTAL_INVALID", "Usage total is not a safe integer.", 500);
    }
    return Number(data);
  }
}

export function createSupabaseStateRepository<TPayload = Record<string, unknown>>(
  tableName: CoreStateTableName,
): CoreStateRepository<TPayload> {
  return new SupabaseCoreStateRepository<TPayload>(tableName);
}

export function createAtomicUsageStateRepository<TPayload = Record<string, unknown>>(
  tableName: AtomicUsageStateTable,
): AtomicUsageStateRepository<TPayload> {
  return new SupabaseCoreStateRepository<TPayload>(tableName);
}
