-- The transaction is rolled back so the browser can use the original fixtures.
BEGIN;
DO $$
DECLARE
  t text;
  n bigint;
  a constant uuid := '00000000-0000-0000-0000-000000000101';
  b constant uuid := '00000000-0000-0000-0000-000000000102';
  fresh uuid := gen_random_uuid();
BEGIN
  IF has_table_privilege('authenticated', 'public.rj_interview_workspace_keys', 'SELECT,INSERT,UPDATE,DELETE')
    OR has_table_privilege('service_role', 'public.rj_interview_workspace_keys', 'INSERT,UPDATE,DELETE')
    OR has_function_privilege('authenticated', 'public.rj_interview_register_workspace()', 'EXECUTE')
  THEN RAISE EXCEPTION 'Unsafe alias registration privileges'; END IF;

  INSERT INTO public.organizations(id) VALUES (fresh);
  IF NOT EXISTS (SELECT FROM public.rj_interview_workspace_keys WHERE workspace_id = fresh AND tenant_key = fresh::text)
  THEN RAISE EXCEPTION 'New workspace missing canonical key'; END IF;
  BEGIN
    INSERT INTO public.rj_interview_workspace_keys VALUES (gen_random_uuid()::text, b);
    RAISE EXCEPTION 'An alias was allowed to impersonate a canonical workspace';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE public.rj_interview_blind_score_lock_f71 SET tenant_id = 'unowned'
      WHERE idempotency_key = 'all-tables-replay';
    RAISE EXCEPTION 'Unregistered workspace accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  SELECT count(*) INTO n FROM pg_catalog.pg_constraint
    WHERE conname = 'core_workspace_owner' AND convalidated AND confdeltype = 'c'
      AND confrelid = 'public.rj_interview_workspace_keys'::regclass;
  IF n <> 65 THEN RAISE EXCEPTION 'Expected 65 validated workspace references, got %', n; END IF;

  DELETE FROM public.organizations WHERE id = a;
  FOREACH t IN ARRAY public.rj_interview_core_tables() LOOP
    EXECUTE format('SELECT count(*) FROM public.%I WHERE tenant_id::text = $1', t) INTO n USING a::text;
    IF n <> 0 THEN RAISE EXCEPTION 'Orphan rows in %', t; END IF;
  END LOOP;
  IF EXISTS (SELECT FROM public.rj_interview_core_usage_ledger WHERE tenant_id = a)
    OR EXISTS (SELECT FROM public.rj_interview_comms_delivery_log_f26 WHERE tenant_id = 'workspace:alpha')
    OR NOT EXISTS (SELECT FROM public.rj_interview_comms_delivery_log_f26 WHERE tenant_id = 'workspace:beta')
    OR NOT EXISTS (SELECT FROM public.rj_interview_workspace_keys WHERE workspace_id = b AND tenant_key = b::text)
  THEN RAISE EXCEPTION 'Workspace cascade incomplete or affected a sibling'; END IF;
END $$;
ROLLBACK;

-- The CI database starts with a minimal identity schema. Supply just the
-- session columns used by the report sequestration triggers.
CREATE TABLE IF NOT EXISTS public.projects(id uuid PRIMARY KEY,"organizationId" uuid REFERENCES public.organizations ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS public.interviews(id uuid PRIMARY KEY,"projectId" uuid REFERENCES public.projects,
  "isActive" boolean DEFAULT false,"assessmentCriteria" jsonb,title text);
CREATE TABLE IF NOT EXISTS public.questions(id uuid PRIMARY KEY,"interviewId" uuid REFERENCES public.interviews,"text" text);
CREATE TABLE IF NOT EXISTS public.sessions(id uuid PRIMARY KEY,"interviewId" uuid REFERENCES public.interviews,
  summary text, insights jsonb, themes text[], sentiment jsonb);
GRANT SELECT,INSERT,UPDATE,DELETE ON public.interviews,public.projects,public.questions,public.sessions TO service_role;
