-- The first opt-in callers use UUID workspace identities in both state and ledger.
ALTER TABLE public.rj_interview_core_f01_state_f01 ADD COLUMN create_request_fingerprint text;
ALTER TABLE public.rj_interview_core_f02_state_f02 ADD COLUMN create_request_fingerprint text;

CREATE FUNCTION public.rj_interview_core_insert_with_usage(
  p_table_name text,
  p_state jsonb,
  p_units integer,
  p_event_type text,
  p_request_fingerprint text
) RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_feature_id text;
  v_tenant_id uuid := (p_state->>'tenant_id')::uuid;
  v_actor_id uuid := (p_state->>'actor_id')::uuid;
  v_state_id uuid := (p_state->>'id')::uuid;
  v_request_key text := p_state->>'idempotency_key';
  state_row jsonb;
BEGIN
  v_feature_id := CASE p_table_name
    WHEN 'rj_interview_core_f01_state_f01' THEN 'R04-F01'
    WHEN 'rj_interview_core_f02_state_f02' THEN 'R04-F02'
  END;
  IF v_feature_id IS NULL OR v_tenant_id IS NULL OR v_actor_id IS NULL OR v_state_id IS NULL
     OR NULLIF(btrim(v_request_key), '') IS NULL OR NULLIF(btrim(p_request_fingerprint), '') IS NULL THEN
    RAISE EXCEPTION 'Unsupported atomic usage parameters' USING ERRCODE = '22023';
  END IF;

  EXECUTE pg_catalog.format($insert$
    INSERT INTO public.%I AS state
      (id, tenant_id, actor_id, idempotency_key, status, payload_json, audit_checksum, create_request_fingerprint)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
    RETURNING to_jsonb(state)
  $insert$, p_table_name)
  INTO state_row
  USING v_state_id, v_tenant_id, v_actor_id, v_request_key,
        p_state->>'status', p_state->'payload_json', p_state->>'audit_checksum', p_request_fingerprint;

  IF state_row IS NOT NULL THEN
    INSERT INTO public.rj_interview_core_usage_ledger
      (tenant_id, actor_id, feature_id, resource_id, units_consumed, event_type, audit_checksum)
    VALUES (v_tenant_id, v_actor_id, v_feature_id, v_state_id, p_units, p_event_type, p_state->>'audit_checksum');
    RETURN jsonb_build_object('row', state_row - 'create_request_fingerprint', 'replayed', false);
  END IF;

  -- Read the committed winner after ON CONFLICT has waited for its transaction.
  EXECUTE pg_catalog.format(
    'SELECT to_jsonb(state) FROM public.%I AS state WHERE state.tenant_id = $1 AND state.idempotency_key = $2',
    p_table_name
  )
  INTO state_row USING v_tenant_id, v_request_key;

  IF state_row IS NULL OR state_row->>'create_request_fingerprint' IS DISTINCT FROM p_request_fingerprint THEN
    RAISE EXCEPTION 'Idempotency key belongs to a different or unverifiable request' USING ERRCODE = 'P0409';
  END IF;
  RETURN jsonb_build_object('row', state_row - 'create_request_fingerprint', 'replayed', true);
END;
$function$;

REVOKE ALL ON FUNCTION public.rj_interview_core_insert_with_usage(text, jsonb, integer, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rj_interview_core_insert_with_usage(text, jsonb, integer, text, text)
  TO service_role;
