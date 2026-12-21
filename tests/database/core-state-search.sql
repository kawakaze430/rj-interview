-- This script runs after the usage-total fixture creates two workspaces.
INSERT INTO public.rj_interview_core_f01_state_f01
  (tenant_id, actor_id, idempotency_key, status, payload_json, audit_checksum, updated_at)
SELECT '00000000-0000-0000-0000-000000000101', gen_random_uuid(), 'row-' || i,
       'COMPLETED', '{"text":"unrelated"}', 'fixture', '2025-01-02'::timestamptz
FROM generate_series(1, 125) AS seq(i);

INSERT INTO public.rj_interview_core_f01_state_f01
  (tenant_id, actor_id, idempotency_key, status, payload_json, audit_checksum, updated_at)
VALUES
  ('00000000-0000-0000-0000-000000000101', gen_random_uuid(), 'oldest', 'COMPLETED', '{"text":"aBc inside 10%_ discount"}', 'fixture', '2025-01-01'),
  ('00000000-0000-0000-0000-000000000101', gen_random_uuid(), 'newer', 'DEGRADED', '{"text":"AbC newer"}', 'fixture', '2025-01-03'),
  ('00000000-0000-0000-0000-000000000102', gen_random_uuid(), 'foreign', 'COMPLETED', '{"text":"ABC foreign"}', 'fixture', '2025-01-04');

DO $$
BEGIN
  IF has_function_privilege('anon', 'public.rj_interview_core_state_search(text,uuid,text,text,integer)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.rj_interview_core_state_search(text,uuid,text,text,integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Search must not allow direct tenant callers to select a workspace';
  END IF;
END;
$$;

GRANT SELECT ON public.rj_interview_core_f01_state_f01 TO service_role;
SET ROLE service_role;

DO $$
DECLARE
  tbl constant text := 'rj_interview_core_f01_state_f01';
  tenant constant uuid := '00000000-0000-0000-0000-000000000101';
  matches jsonb;
BEGIN
  matches := public.rj_interview_core_state_search(tbl, tenant, 'COMPLETED', ' abc ', 1);
  IF jsonb_array_length(matches) <> 1 OR matches->0->>'idempotency_key' IS DISTINCT FROM 'oldest' THEN
    RAISE EXCEPTION 'Tenant, status and keyword filtering must occur before the limit';
  END IF;
  matches := public.rj_interview_core_state_search(tbl, tenant, NULL, 'abc', 2);
  IF jsonb_array_length(matches) <> 2 OR matches->0->>'idempotency_key' IS DISTINCT FROM 'newer' THEN
    RAISE EXCEPTION 'Search must preserve descending update order';
  END IF;
  matches := public.rj_interview_core_state_search(tbl, tenant, NULL, '%_', 150);
  IF jsonb_array_length(matches) <> 1 OR matches->0->>'idempotency_key' IS DISTINCT FROM 'oldest' THEN
    RAISE EXCEPTION 'Search input must match literal text';
  END IF;
  IF jsonb_array_length(public.rj_interview_core_state_search(tbl, tenant, NULL, 'unrelated', 150)) <> 100 THEN
    RAISE EXCEPTION 'Search result cap must remain 100';
  END IF;
  IF public.rj_interview_core_state_search(tbl, tenant, NULL, 'no matching text', 10) IS DISTINCT FROM '[]'::jsonb THEN
    RAISE EXCEPTION 'No matches must return an empty array';
  END IF;
END;
$$;

RESET ROLE;
