SET ROLE service_role;
SELECT public.rj_interview_core_insert_with_usage(
  'rj_interview_core_f02_state_f02',
  jsonb_build_object(
    'id', gen_random_uuid(), 'tenant_id', '00000000-0000-0000-0000-000000000102',
    'actor_id', '00000000-0000-0000-0000-000000000201',
    'idempotency_key', 'racing-retries', 'status', 'COMPLETED',
    'payload_json', '{}'::jsonb, 'audit_checksum', 'fixture'
  ),
  3, 'test.atomic-race', 'race-fingerprint'
)->>'replayed';
