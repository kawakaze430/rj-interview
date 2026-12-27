-- Run as part of the disposable PostgreSQL contracts job, after the tenant fixtures.
GRANT SELECT, INSERT ON public.rj_interview_core_f01_state_f01,
  public.rj_interview_core_f02_state_f02, public.rj_interview_core_usage_ledger TO service_role;

DO $$
BEGIN
  IF has_function_privilege('anon', 'public.rj_interview_core_insert_with_usage(text,jsonb,integer,text,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.rj_interview_core_insert_with_usage(text,jsonb,integer,text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Transactional charge must only be callable by the server role';
  END IF;
END;
$$;

SET ROLE service_role;
DO $$
DECLARE
  tenant constant uuid := '00000000-0000-0000-0000-000000000101';
  state jsonb := jsonb_build_object(
    'id', gen_random_uuid(), 'tenant_id', tenant, 'actor_id', gen_random_uuid(),
    'idempotency_key', 'atomic-rollback', 'status', 'COMPLETED',
    'payload_json', '{}'::jsonb, 'audit_checksum', 'fixture'
  );
  reply jsonb;
BEGIN
  BEGIN
    PERFORM public.rj_interview_core_insert_with_usage('rj_interview_core_f01_state_f01', state, 0, 'test.atomic', 'request-a');
    RAISE EXCEPTION 'An invalid ledger row unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
  IF EXISTS (SELECT 1 FROM public.rj_interview_core_f01_state_f01 WHERE idempotency_key = 'atomic-rollback') THEN
    RAISE EXCEPTION 'Failed ledger insert left a state row behind';
  END IF;

  reply := public.rj_interview_core_insert_with_usage('rj_interview_core_f01_state_f01', state, 2, 'test.atomic', 'request-a');
  IF reply->>'replayed' IS DISTINCT FROM 'false' OR reply->'row'->>'id' IS DISTINCT FROM state->>'id' THEN
    RAISE EXCEPTION 'New state was not returned as a new write';
  END IF;
  reply := public.rj_interview_core_insert_with_usage('rj_interview_core_f01_state_f01', state, 2, 'test.atomic', 'request-a');
  IF reply->>'replayed' IS DISTINCT FROM 'true' OR reply->'row'->>'id' IS DISTINCT FROM state->>'id' THEN
    RAISE EXCEPTION 'Retry did not replay the same state';
  END IF;
  BEGIN
    PERFORM public.rj_interview_core_insert_with_usage('rj_interview_core_f01_state_f01', state, 2, 'test.atomic', 'request-b');
    RAISE EXCEPTION 'An unrelated request reused the idempotency key';
  EXCEPTION WHEN SQLSTATE 'P0409' THEN
    NULL;
  END;
  IF (SELECT count(*) FROM public.rj_interview_core_usage_ledger WHERE tenant_id = tenant AND resource_id = (state->>'id')::uuid AND units_consumed = 2) <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one usage charge for the state';
  END IF;
END;
$$;
RESET ROLE;
