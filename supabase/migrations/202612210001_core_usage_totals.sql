-- Aggregate before returning over PostgREST so row limits do not undercount usage.
CREATE OR REPLACE FUNCTION public.rj_interview_core_usage_total(
  p_tenant_id uuid,
  p_feature_id text
) RETURNS text
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE(SUM(units_consumed), 0)::text
  FROM public.rj_interview_core_usage_ledger
  WHERE tenant_id = p_tenant_id AND feature_id = p_feature_id;
$$;

-- RPC is internal to the server repository. Never grant tenant callers the
-- ability to select the tenant identifier themselves through this function.
REVOKE ALL ON FUNCTION public.rj_interview_core_usage_total(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rj_interview_core_usage_total(uuid, text) TO service_role;
