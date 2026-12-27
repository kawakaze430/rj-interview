-- This script runs after the usage-total fixture creates two workspaces.
INSERT INTO public.rj_interview_core_f01_state_f01
  (id, tenant_id, actor_id, idempotency_key, status, payload_json, audit_checksum, updated_at)
SELECT ('20000000-0000-0000-0000-' || lpad(i::text, 12, '0'))::uuid,
       '00000000-0000-0000-0000-000000000101', gen_random_uuid(), 'row-' || i,
       'COMPLETED', '{"text":"unrelated"}', 'fixture', '2025-01-02'::timestamptz
FROM generate_series(1, 125) AS seq(i);

INSERT INTO public.rj_interview_core_f01_state_f01
  (tenant_id, actor_id, idempotency_key, status, payload_json, audit_checksum, updated_at)
VALUES
  ('00000000-0000-0000-0000-000000000101', gen_random_uuid(), 'oldest', 'COMPLETED', '{"text":"State-Search-Token inside 10%_ discount"}', 'fixture', '2025-01-01'),
  ('00000000-0000-0000-0000-000000000101', gen_random_uuid(), 'newer', 'DEGRADED', '{"text":"STATE-SEARCH-TOKEN newer"}', 'fixture', '2025-01-03'),
  ('00000000-0000-0000-0000-000000000102', gen_random_uuid(), 'foreign', 'COMPLETED', '{"text":"state-search-token foreign"}', 'fixture', '2025-01-04');

DO $$
BEGIN
  IF has_function_privilege('anon', 'public.rj_interview_core_state_search(text,text,text,text,integer)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.rj_interview_core_state_search(text,text,text,text,integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Search must not allow direct tenant callers to select a workspace';
  END IF;
END;
$$;

GRANT SELECT ON public.rj_interview_core_f01_state_f01 TO service_role;
SET ROLE service_role;

DO $$
DECLARE
  tbl constant text := 'rj_interview_core_f01_state_f01';
  tenant constant text := '00000000-0000-0000-0000-000000000101';
  matches jsonb;
BEGIN
  matches := public.rj_interview_core_state_search(tbl, tenant, 'COMPLETED', ' state-search-token ', 1);
  IF jsonb_array_length(matches) <> 1 OR matches->0->>'idempotency_key' IS DISTINCT FROM 'oldest' THEN
    RAISE EXCEPTION 'Tenant/status/keyword filtering before limit: got % results, first fixture %', jsonb_array_length(matches), matches->0->>'idempotency_key';
  END IF;
  matches := public.rj_interview_core_state_search(tbl, tenant, NULL, 'state-search-token', 2);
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
  matches := public.rj_interview_core_state_search(tbl, tenant, NULL, '20000000-0000-0000-0000-000000000001', 10);
  IF jsonb_array_length(matches) <> 1 OR matches->0->>'idempotency_key' IS DISTINCT FROM 'row-1' THEN
    RAISE EXCEPTION 'State ID search did not return the expected fixture';
  END IF;
  IF jsonb_array_length(public.rj_interview_core_state_search(tbl, tenant, NULL, 'degraded', 10)) <> 1 THEN
    RAISE EXCEPTION 'State status search did not return the expected fixture';
  END IF;
  IF public.rj_interview_core_state_search(tbl, tenant, NULL, 'no matching text', 10) IS DISTINCT FROM '[]'::jsonb THEN
    RAISE EXCEPTION 'No matches must return an empty array';
  END IF;
END;
$$;

RESET ROLE;

-- Batch 6 uses text workspace keys; preserve those keys without UUID coercion.
INSERT INTO public.rj_interview_comms_delivery_log_f26
  (id, tenant_id, actor_id, idempotency_key, status, payload_json, audit_checksum)
VALUES
  (gen_random_uuid(), 'workspace:alpha', 'actor:one', 'alpha', 'COMPLETED', '{"text":"shared phrase"}', 'fixture'),
  (gen_random_uuid(), 'workspace:beta', 'actor:two', 'beta', 'COMPLETED', '{"text":"shared phrase"}', 'fixture');

DO $$
DECLARE
  entry record;
  total integer := 0;
BEGIN
  FOR entry IN
    SELECT table_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND starts_with(table_name, 'rj_interview_')
      AND column_name = 'idempotency_key'
  LOOP
    EXECUTE format('GRANT SELECT ON public.%I TO service_role', entry.table_name);
    total := total + 1;
  END LOOP;
  IF total <> 80 THEN
    RAISE EXCEPTION 'Expected all 80 foundation state tables, found %', total;
  END IF;
END;
$$;

SET ROLE service_role;
DO $$
DECLARE
  entry record;
  matches jsonb;
  total integer := 0;
BEGIN
  matches := public.rj_interview_core_state_search(
    'rj_interview_comms_delivery_log_f26', 'workspace:alpha', 'COMPLETED', 'shared phrase', 10
  );
  IF jsonb_array_length(matches) <> 1 OR matches->0->>'idempotency_key' IS DISTINCT FROM 'alpha' THEN
    RAISE EXCEPTION 'Text tenant keys should preserve workspace isolation';
  END IF;

  FOR entry IN
    SELECT table_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND starts_with(table_name, 'rj_interview_')
      AND column_name = 'idempotency_key'
  LOOP
    matches := public.rj_interview_core_state_search(
      entry.table_name, '00000000-0000-0000-0000-000000000103', NULL, 'unmatched', 1
    );
    IF matches IS DISTINCT FROM '[]'::jsonb THEN
      RAISE EXCEPTION 'Unexpected search result from %', entry.table_name;
    END IF;
    total := total + 1;
  END LOOP;
  IF total <> 80 THEN
    RAISE EXCEPTION 'Service role exercised % tables instead of 80', total;
  END IF;
END;
$$;
RESET ROLE;
