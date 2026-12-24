-- Shared per-workspace buckets. Only trusted server code may consume tokens.
CREATE TABLE public.rj_interview_tenant_rate_buckets (
  tenant_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  scope text NOT NULL CHECK (char_length(scope) BETWEEN 1 AND 100),
  tokens numeric NOT NULL CHECK (tokens >= 0),
  refilled_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, scope)
);

ALTER TABLE public.rj_interview_tenant_rate_buckets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.rj_interview_tenant_rate_buckets FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.rj_interview_tenant_rate_buckets TO service_role;

CREATE FUNCTION public.rj_interview_core_consume_rate_bucket(
  p_tenant_id uuid,
  p_scope text,
  p_capacity integer,
  p_refill_per_second numeric,
  p_cost integer
) RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_now timestamptz;
  v_last_refill timestamptz;
  v_tokens numeric;
  v_allowed boolean;
  v_retry integer;
BEGIN
  IF p_tenant_id IS NULL OR p_scope IS NULL OR p_scope !~ '^[a-z0-9][a-z0-9._:-]{0,99}$'
     OR p_capacity IS NULL OR p_capacity NOT BETWEEN 1 AND 10000
     OR p_refill_per_second IS NULL OR p_refill_per_second NOT BETWEEN 0.01 AND 10000
     OR p_cost IS NULL OR p_cost NOT BETWEEN 1 AND p_capacity THEN
    RAISE EXCEPTION 'Invalid rate bucket configuration' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.rj_interview_tenant_rate_buckets (tenant_id, scope, tokens, refilled_at)
  VALUES (p_tenant_id, p_scope, p_capacity, clock_timestamp())
  ON CONFLICT (tenant_id, scope) DO NOTHING;

  SELECT bucket.tokens, bucket.refilled_at
    INTO STRICT v_tokens, v_last_refill
  FROM public.rj_interview_tenant_rate_buckets AS bucket
  WHERE bucket.tenant_id = p_tenant_id AND bucket.scope = p_scope
  FOR UPDATE;

  -- Get the time after taking the lock so waiting clients cannot write stale state.
  v_now := GREATEST(clock_timestamp(), v_last_refill);
  v_tokens := LEAST(p_capacity, v_tokens + EXTRACT(EPOCH FROM (v_now - v_last_refill)) * p_refill_per_second);
  v_allowed := v_tokens >= p_cost;
  IF v_allowed THEN
    v_tokens := v_tokens - p_cost;
    v_retry := 0;
  ELSE
    v_retry := GREATEST(1, CEIL((p_cost - v_tokens) / p_refill_per_second)::integer);
  END IF;

  UPDATE public.rj_interview_tenant_rate_buckets AS bucket
  SET tokens = v_tokens, refilled_at = v_now
  WHERE bucket.tenant_id = p_tenant_id AND bucket.scope = p_scope;

  RETURN jsonb_build_object(
    'allowed', v_allowed, 'remaining', FLOOR(v_tokens)::integer, 'retryAfterSeconds', v_retry
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.rj_interview_core_consume_rate_bucket(uuid, text, integer, numeric, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rj_interview_core_consume_rate_bucket(uuid, text, integer, numeric, integer)
  TO service_role;
