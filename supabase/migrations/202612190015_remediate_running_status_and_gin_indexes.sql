-- Remediation Migration (R04-F01..R04-F70) — Part of #1, Part of #2
-- Aligns status CHECK constraint with CoreExecutionStatus ('PENDING','RUNNING','COMPLETED','DEGRADED','FAILED')
-- and adds GIN indexes on payload_json across all 70 production state tables.

DO $$
DECLARE
  t text;
  c_name text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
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
    'rj_interview_accommodations_r18_f70'
  ] LOOP
    FOR c_name IN
      SELECT conname
      FROM pg_constraint
      WHERE conrelid = format('public.%I', t)::regclass
        AND contype = 'c'
        AND pg_get_constraintdef(oid) LIKE '%status%'
    LOOP
      EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT IF EXISTS %I;', t, c_name);
    END LOOP;

    EXECUTE format(
      'ALTER TABLE public.%I ADD CONSTRAINT %I CHECK (status IN (''PENDING'', ''RUNNING'', ''COMPLETED'', ''DEGRADED'', ''FAILED''));',
      t,
      t || '_status_check'
    );

    EXECUTE format(
      'CREATE INDEX IF NOT EXISTS %I ON public.%I USING GIN (payload_json jsonb_path_ops);',
      'idx_' || t || '_payload_gin',
      t
    );
  END LOOP;
END $$;
