-- Review tables have both a natural key and the tenant replay key. During a
-- race, a targeted ON CONFLICT can surface a unique violation on the other
-- index before reaching the verified replay path. Arbitrate on all unique
-- indexes, then require an exact tenant, actor, key, input and usage match.
-- Only an actual insert may charge. An unrelated collision still raises P0409.
-- This replaces the foundation function without changing its signature or ACL.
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
    ON CONFLICT DO NOTHING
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
