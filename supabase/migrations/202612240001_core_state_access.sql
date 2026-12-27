-- Keep one audited mapping for names, feature identifiers and tenant types.
-- Array position is the R04 feature number. No identifier comes from a client.
CREATE OR REPLACE FUNCTION public.rj_interview_core_tables()
RETURNS text[] LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT ARRAY[
    'rj_interview_core_f01_state_f01',
    'rj_interview_core_f02_state_f02',
    'rj_interview_core_f03_state_f03',
    'rj_interview_core_f04_state_f04',
    'rj_interview_core_f05_state_f05',
    'rj_interview_core_f06_state_f06',
    'rj_interview_core_f07_state_f07',
    'rj_interview_core_f08_state_f08',
    'rj_interview_reliability_incidents_f09',
    'rj_interview_ai_routing_traces_f10',
    'rj_interview_telemetry_slo_windows_f11',
    'rj_interview_mcp_tool_invocations_f12',
    'rj_interview_cloudevents_outbox_f13',
    'rj_interview_search_sync_checkpoints_f14',
    'rj_interview_ci_quality_snapshots_f15',
    'rj_interview_api_key_grants_f16',
    'rj_interview_storage_partition_catalog_f17',
    'rj_interview_security_audit_ledger_f18',
    'rj_interview_onboarding_progress_f19',
    'rj_interview_billing_entitlements_f20',
    'rj_interview_perf_benchmark_runs_f21',
    'rj_interview_collab_crdt_snapshots_f22',
    'rj_interview_report_schedules_f23',
    'rj_interview_document_export_jobs_f24',
    'rj_interview_experiment_assignments_f25',
    'rj_interview_comms_delivery_log_f26',
    'rj_interview_enterprise_scim_sync_f27',
    'rj_interview_graph_sync_entities_f28',
    'rj_interview_audio_media_sessions_f29',
    'rj_interview_ocr_extraction_jobs_f30',
    'rj_interview_deployment_release_meta_f31',
    'rj_interview_installed_extensions_f32',
    'rj_interview_i18n_override_bundles_f33',
    'rj_interview_mobile_sync_cursors_f34',
    'rj_interview_autonomous_agent_runs_f35',
    'rj_interview_regional_shard_directory_f36',
    'rj_interview_ecosystem_federation_links_f37',
    'rj_interview_web_workspace_sessions_f38',
    'rj_interview_desktop_sync_state_f39',
    'rj_interview_platform_integration_bindings_f40',
    'rj_interview_incident_response_labs_f41',
    'rj_interview_ai_pair_programming_f42',
    'rj_interview_panel_load_balancer_f43',
    'rj_interview_calibration_consensus_f44',
    'rj_interview_bias_audit_runs_f45',
    'rj_interview_devops_k8s_sandboxes_f46',
    'rj_interview_ml_notebook_evals_f47',
    'rj_interview_frontend_a11y_graders_f48',
    'rj_interview_leak_radar_variants_f49',
    'rj_interview_interviewer_coaching_f50',
    'rj_interview_signal_contradictions_f51',
    'rj_interview_appsec_assessments_f52',
    'rj_interview_exec_pm_case_rooms_f53',
    'rj_interview_pack_governance_f54',
    'rj_interview_liveness_id_checks_f55',
    'rj_interview_low_bw_recovery_f56',
    'rj_interview_predictive_validity_f57',
    'rj_interview_career_ladder_maps_f58',
    'rj_interview_db_query_plan_labs_f59',
    'rj_interview_silver_medalist_pools_f60',
    'rj_interview_rpo_client_workspaces_f61',
    'rj_interview_reference_checks_f62',
    'rj_interview_embedded_firmware_labs_f63',
    'rj_interview_cefr_evaluations_f64',
    'rj_interview_shadow_calibration_f65',
    'rj_interview_keystroke_forensics_f66',
    'rj_interview_irt_adaptive_tests_f67',
    'rj_interview_regional_pinning_f68',
    'rj_interview_cx_deescalation_sims_f69',
    'rj_interview_accommodations_r18_f70',
    'rj_interview_blind_score_lock_f71',
    'rj_interview_api_design_studio_f72',
    'rj_interview_zero_training_vault_f73',
    'rj_interview_pstn_whatsapp_screening_f74',
    'rj_interview_candidate_nps_diagnostics_f75',
    'rj_interview_internal_mobility_skills_f76',
    'rj_interview_enterprise_mcp_server_f77',
    'rj_interview_longitudinal_talent_graph_f78',
    'rj_interview_open_weight_model_strategy_f79',
    'rj_interview_autonomous_nl_execution_f80'
  ]::text[];
$$;
REVOKE ALL ON FUNCTION public.rj_interview_core_tables() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rj_interview_core_tables() TO service_role;

-- Authenticated Studio clients can only read their own activity metadata.
-- Full payloads, writes and billing are server-only, including for viewers.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY public.rj_interview_core_tables() LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS create_request_fingerprint text', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO service_role', t);
    EXECUTE format('GRANT SELECT (id, tenant_id, actor_id, status, version, updated_at) ON public.%I TO authenticated', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_tenant_isolation', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON public.%I', t);
    EXECUTE format('DROP POLICY IF EXISTS core_own_activity ON public.%I', t);
    EXECUTE format($policy$
      CREATE POLICY core_own_activity ON public.%1$I FOR SELECT TO authenticated
      USING (
        %1$I.actor_id::text = (SELECT auth.uid())::text AND
        EXISTS (
          SELECT 1 FROM public.organization_members m
          WHERE m."userId" = (SELECT auth.uid())
            AND m."workspaceId"::text = %1$I.tenant_id::text
        )
      )
    $policy$, t);
  END LOOP;
END $$;

-- Keep historical UUID references intact. A prefixed ID has its own column
-- so two distinct opaque IDs cannot be billed under a shared UUID suffix.
ALTER TABLE public.rj_interview_core_usage_ledger
  ADD COLUMN IF NOT EXISTS external_resource_id text;
ALTER TABLE public.rj_interview_core_usage_ledger ALTER COLUMN resource_id DROP NOT NULL;
ALTER TABLE public.rj_interview_core_usage_ledger DROP CONSTRAINT IF EXISTS core_usage_resource_check;
ALTER TABLE public.rj_interview_core_usage_ledger ADD CONSTRAINT core_usage_resource_check CHECK (
  num_nonnulls(resource_id, external_resource_id) = 1 AND
  (external_resource_id IS NULL OR length(btrim(external_resource_id)) BETWEEN 1 AND 256)
);
REVOKE ALL ON public.rj_interview_core_usage_ledger FROM PUBLIC, anon, authenticated;
GRANT INSERT, SELECT ON public.rj_interview_core_usage_ledger TO service_role;

-- Bind the member and charge to the same canonical workspace. Composite
-- text keys cannot be converted into a billing account by splitting a string.
CREATE OR REPLACE FUNCTION public.rj_interview_core_insert_with_usage(
  p_table_name text, p_state jsonb, p_units integer, p_event_type text,
  p_request_fingerprint text
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  ordinal integer := array_position(public.rj_interview_core_tables(), p_table_name);
  feature text := 'R04-F' || lpad(ordinal::text, 2, '0');
  tenant uuid := (p_state->>'tenant_id')::uuid;
  actor uuid := (p_state->>'actor_id')::uuid;
  resource text := p_state->>'id';
  request_key text := p_state->>'idempotency_key';
  winner jsonb;
  charge_key text;
BEGIN
  IF ordinal IS NULL OR tenant IS NULL OR actor IS NULL OR
     nullif(btrim(resource), '') IS NULL OR nullif(btrim(request_key), '') IS NULL OR
     nullif(btrim(p_request_fingerprint), '') IS NULL OR nullif(btrim(p_event_type), '') IS NULL THEN
    RAISE EXCEPTION 'Invalid state and usage request' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.organization_members m WHERE m."workspaceId" = tenant
    AND m."userId" = actor AND m.role::text IN ('OWNER','ADMIN','MEMBER') FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Workspace access required' USING ERRCODE = '42501';
  END IF;
  -- Preserve the create fingerprint through later edits, bind the charge
  -- parameters and actor separately from any domain-supplied fingerprint.
  charge_key := jsonb_build_array(p_request_fingerprint, p_units, p_event_type)::text;
  EXECUTE format($sql$
    INSERT INTO public.%1$I AS target
      (id, tenant_id, actor_id, idempotency_key, status, payload_json,
       audit_checksum, create_request_fingerprint %2$s)
    SELECT x.id, x.tenant_id, x.actor_id, x.idempotency_key, x.status, x.payload_json,
           x.audit_checksum, $2 %3$s
    FROM jsonb_populate_record(NULL::public.%1$I, $1) AS x
    ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
    RETURNING to_jsonb(target)
  $sql$, p_table_name, CASE WHEN ordinal >= 71 THEN ', feature_id' ELSE '' END,
    CASE WHEN ordinal >= 71 THEN ', $3' ELSE '' END)
    INTO winner USING p_state || jsonb_build_object('tenant_id', tenant, 'actor_id', actor),
      charge_key, feature;

  IF winner IS NULL THEN
    EXECUTE format($sql$
      SELECT to_jsonb(s) FROM public.%1$I s
      WHERE s.tenant_id = (jsonb_populate_record(NULL::public.%1$I,
        jsonb_build_object('tenant_id', $1))).tenant_id AND s.idempotency_key = $2
      FOR SHARE
    $sql$, p_table_name) INTO winner USING tenant, request_key;
    IF winner IS NULL OR winner->>'actor_id' IS DISTINCT FROM actor::text
      OR (winner->>'create_request_fingerprint' IS DISTINCT FROM charge_key AND
        NOT (ordinal <= 2 AND coalesce(winner->>'create_request_fingerprint' = p_request_fingerprint, false)
          AND EXISTS (
            SELECT 1 FROM public.rj_interview_core_usage_ledger l
            WHERE l.tenant_id = tenant AND l.actor_id = actor AND l.feature_id = feature
              AND l.resource_id::text = winner->>'id' AND l.units_consumed = p_units
              AND l.event_type = p_event_type
          ))) THEN
      RAISE EXCEPTION 'Idempotency conflict' USING ERRCODE = 'P0409';
    END IF;
    RETURN jsonb_build_object('row', winner - 'create_request_fingerprint', 'replayed', true);
  END IF;
  INSERT INTO public.rj_interview_core_usage_ledger
    (tenant_id, actor_id, feature_id, resource_id, external_resource_id, units_consumed, event_type, audit_checksum)
  VALUES (tenant, actor, feature,
    CASE WHEN ordinal <= 70 THEN resource::uuid END,
    CASE WHEN ordinal >= 71 THEN resource END,
    p_units, p_event_type, winner->>'audit_checksum');
  RETURN jsonb_build_object('row', winner - 'create_request_fingerprint', 'replayed', false);
END;
$$;
REVOKE ALL ON FUNCTION public.rj_interview_core_insert_with_usage(text,jsonb,integer,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rj_interview_core_insert_with_usage(text,jsonb,integer,text,text)
  TO service_role;
