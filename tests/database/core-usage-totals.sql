-- Run in a disposable database: this fixture uses synthetic workspace IDs.
INSERT INTO public.organizations (id) VALUES
  ('00000000-0000-0000-0000-000000000101'),
  ('00000000-0000-0000-0000-000000000102');

INSERT INTO public.rj_interview_core_usage_ledger
  (tenant_id, actor_id, feature_id, resource_id, units_consumed, event_type, audit_checksum)
SELECT '00000000-0000-0000-0000-000000000101', gen_random_uuid(), 'R04-F01',
       gen_random_uuid(), 1, 'test', 'fixture'
FROM generate_series(1, 1201);

INSERT INTO public.rj_interview_core_usage_ledger
  (tenant_id, actor_id, feature_id, resource_id, units_consumed, event_type, audit_checksum)
VALUES
  ('00000000-0000-0000-0000-000000000101', gen_random_uuid(), 'R04-F02', gen_random_uuid(), 7, 'test', 'fixture'),
  ('00000000-0000-0000-0000-000000000102', gen_random_uuid(), 'R04-F01', gen_random_uuid(), 11, 'test', 'fixture');

DO $$
BEGIN
  IF has_function_privilege('anon', 'public.rj_interview_core_usage_total(uuid,text)', 'EXECUTE')
    OR has_function_privilege('authenticated', 'public.rj_interview_core_usage_total(uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Usage aggregation must not be granted to a tenant caller';
  END IF;
END;
$$;

GRANT SELECT ON public.rj_interview_core_usage_ledger TO service_role;
SET ROLE service_role;

DO $$
BEGIN
  IF public.rj_interview_core_usage_total('00000000-0000-0000-0000-000000000101', 'R04-F01') IS DISTINCT FROM '1201' THEN
    RAISE EXCEPTION 'Tenant-scoped total did not include all 1201 rows';
  END IF;
  IF public.rj_interview_core_usage_total('00000000-0000-0000-0000-000000000102', 'R04-F01') IS DISTINCT FROM '11' THEN
    RAISE EXCEPTION 'Second tenant total is not isolated';
  END IF;
  IF public.rj_interview_core_usage_total('00000000-0000-0000-0000-000000000101', 'R04-F02') IS DISTINCT FROM '7' THEN
    RAISE EXCEPTION 'Feature total is not isolated';
  END IF;
  IF public.rj_interview_core_usage_total('00000000-0000-0000-0000-000000000102', 'R04-F02') IS DISTINCT FROM '0' THEN
    RAISE EXCEPTION 'Empty total did not return zero';
  END IF;
END;
$$;

RESET ROLE;
