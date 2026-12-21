DO $$
BEGIN
  IF has_function_privilege('anon', 'public.rj_interview_core_consume_rate_bucket(uuid,text,integer,numeric,integer)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.rj_interview_core_consume_rate_bucket(uuid,text,integer,numeric,integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Rate buckets must be accessed only by trusted server code';
  END IF;
END;
$$;

SET ROLE service_role;
DO $$
DECLARE
  first_tenant constant uuid := '00000000-0000-0000-0000-000000000101';
  other_tenant constant uuid := '00000000-0000-0000-0000-000000000102';
  reply jsonb;
BEGIN
  reply := public.rj_interview_core_consume_rate_bucket(first_tenant, 'coach', 2, 0.01, 2);
  IF reply IS DISTINCT FROM '{"allowed":true,"remaining":0,"retryAfterSeconds":0}'::jsonb THEN
    RAISE EXCEPTION 'Initial request should consume two tokens';
  END IF;
  reply := public.rj_interview_core_consume_rate_bucket(first_tenant, 'coach', 2, 0.01, 1);
  IF reply->>'allowed' IS DISTINCT FROM 'false' OR (reply->>'retryAfterSeconds')::integer < 1 THEN
    RAISE EXCEPTION 'Same scope should deny requests when the bucket is exhausted';
  END IF;
  IF public.rj_interview_core_consume_rate_bucket(first_tenant, 'rubric', 2, 0.01, 2)->>'allowed' IS DISTINCT FROM 'true'
    OR public.rj_interview_core_consume_rate_bucket(other_tenant, 'coach', 2, 0.01, 2)->>'allowed' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Tenant and workload must have separate buckets';
  END IF;

  UPDATE public.rj_interview_tenant_rate_buckets
  SET refilled_at = clock_timestamp() - interval '250 seconds'
  WHERE tenant_id = first_tenant AND scope = 'coach';
  reply := public.rj_interview_core_consume_rate_bucket(first_tenant, 'coach', 2, 0.01, 1);
  IF reply IS DISTINCT FROM '{"allowed":true,"remaining":1,"retryAfterSeconds":0}'::jsonb THEN
    RAISE EXCEPTION 'Refill must restore tokens up to capacity';
  END IF;
END;
$$;
RESET ROLE;
