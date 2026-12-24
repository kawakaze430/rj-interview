-- Distributed circuit state. One row per tenant and stable provider scope.
CREATE TABLE public.rj_interview_core_circuits (
  tenant_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  scope text NOT NULL,
  epoch uuid NOT NULL DEFAULT gen_random_uuid(),
  failures timestamptz[] NOT NULL DEFAULT '{}',
  open_until timestamptz,
  probe_until timestamptz,
  PRIMARY KEY (tenant_id, scope)
);
ALTER TABLE public.rj_interview_core_circuits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rj_interview_core_circuits FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.rj_interview_core_circuits TO service_role;

CREATE FUNCTION public.rj_interview_core_circuit_event(
  p_tenant uuid, p_scope text, p_event text, p_epoch uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  s public.rj_interview_core_circuits%ROWTYPE;
  ts timestamptz;
  recent timestamptz[];
BEGIN
  IF p_tenant IS NULL OR p_scope IS NULL OR p_scope !~ '^[A-Za-z0-9_.:-]{1,96}$'
     OR p_event IS NULL OR p_event NOT IN ('acquire','success','failure')
     OR ((p_event = 'acquire') <> (p_epoch IS NULL)) THEN
    RAISE EXCEPTION 'Invalid circuit event' USING ERRCODE = '22023';
  END IF;
  -- Avoid insert traffic on the hot path. Missing settlements cannot create state.
  SELECT * INTO s FROM public.rj_interview_core_circuits
    WHERE tenant_id = p_tenant AND scope = p_scope FOR UPDATE;
  IF NOT FOUND THEN
    IF p_event <> 'acquire' THEN RETURN jsonb_build_object('applied', false); END IF;
    INSERT INTO public.rj_interview_core_circuits (tenant_id, scope)
      VALUES (p_tenant, p_scope) ON CONFLICT DO NOTHING;
    SELECT * INTO STRICT s FROM public.rj_interview_core_circuits
      WHERE tenant_id = p_tenant AND scope = p_scope FOR UPDATE;
  END IF;
  ts := clock_timestamp();
  IF p_event = 'acquire' THEN
    IF s.open_until IS NULL THEN
      RETURN jsonb_build_object('epoch', s.epoch, 'retryAfterSeconds', 0);
    END IF;
    IF greatest(s.open_until, s.probe_until) > ts THEN
      RETURN jsonb_build_object('epoch', NULL, 'retryAfterSeconds',
        ceil(extract(epoch FROM greatest(s.open_until, s.probe_until) - ts))::int);
    END IF;
    -- At most one active half-open probe; change epoch to fence late outcomes.
    UPDATE public.rj_interview_core_circuits
      SET epoch = gen_random_uuid(), probe_until = ts + interval '30 seconds'
      WHERE tenant_id = p_tenant AND scope = p_scope RETURNING epoch INTO s.epoch;
    RETURN jsonb_build_object('epoch', s.epoch, 'retryAfterSeconds', 0);
  END IF;
  IF p_epoch <> s.epoch OR (s.open_until IS NOT NULL AND
      (s.probe_until IS NULL OR s.probe_until <= ts)) THEN
    RETURN jsonb_build_object('applied', false);
  END IF;
  IF s.probe_until IS NOT NULL THEN
    UPDATE public.rj_interview_core_circuits
      SET epoch = gen_random_uuid(), failures = '{}', probe_until = NULL,
        open_until = CASE WHEN p_event = 'failure' THEN ts + interval '15 seconds' ELSE NULL END
      WHERE tenant_id = p_tenant AND scope = p_scope;
  ELSIF p_event = 'failure' THEN
    SELECT coalesce(array_agg(f), '{}') || ARRAY[ts] INTO recent
      FROM unnest(s.failures) AS t(f) WHERE f > ts - interval '30 seconds';
    IF cardinality(recent) >= 5 THEN
      UPDATE public.rj_interview_core_circuits
        SET epoch = gen_random_uuid(), failures = '{}', open_until = ts + interval '15 seconds'
        WHERE tenant_id = p_tenant AND scope = p_scope;
    ELSE
      UPDATE public.rj_interview_core_circuits SET failures = recent
        WHERE tenant_id = p_tenant AND scope = p_scope;
    END IF;
  END IF;
  RETURN jsonb_build_object('applied', true);
END;
$$;
REVOKE ALL ON FUNCTION public.rj_interview_core_circuit_event(uuid,text,text,uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rj_interview_core_circuit_event(uuid,text,text,uuid)
  TO service_role;
