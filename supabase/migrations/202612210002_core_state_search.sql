-- Search the tenant's eligible rows before applying the result cap.
-- The state table's row type converts the workspace key to uuid or text.
CREATE OR REPLACE FUNCTION public.rj_interview_core_state_search(
  p_table_name text,
  p_tenant_id text,
  p_status text,
  p_search text,
  p_limit integer
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  search_result jsonb;
BEGIN
  -- Keep in sync with CoreStateTableName; other application tables are out of scope.
  IF p_table_name IS NULL OR NOT (p_table_name = ANY (ARRAY[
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
  ])) THEN
    RAISE EXCEPTION 'Unsupported core state table' USING ERRCODE = '22023';
  END IF;

  EXECUTE pg_catalog.format($query$
    SELECT COALESCE(jsonb_agg(to_jsonb(items) ORDER BY items.updated_at DESC, items.id DESC), '[]'::jsonb)
    FROM (
      SELECT state.*
      FROM public.%1$I AS state
      WHERE state.tenant_id = (
        pg_catalog.jsonb_populate_record(
          NULL::public.%1$I,
          pg_catalog.jsonb_build_object('tenant_id', $1)
        )
      ).tenant_id
        AND ($2 IS NULL OR state.status = $2)
        AND (
          strpos(lower(state.id::text), lower($3)) > 0
          OR strpos(lower(state.status), lower($3)) > 0
          OR strpos(lower(state.payload_json::text), lower($3)) > 0
        )
      ORDER BY state.updated_at DESC, state.id DESC
      LIMIT LEAST(GREATEST(COALESCE($4, 50), 1), 100)
    ) AS items
  $query$, p_table_name)
  INTO search_result
  USING p_tenant_id, p_status, btrim(p_search), p_limit;

  RETURN search_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.rj_interview_core_state_search(text, text, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rj_interview_core_state_search(text, text, text, text, integer) TO service_role;
