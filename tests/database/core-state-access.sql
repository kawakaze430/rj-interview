-- Real authenticated and service roles in a disposable database.
INSERT INTO public.organization_members ("workspaceId", "userId", role) VALUES
 ('00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000201', 'MEMBER'),
 ('00000000-0000-0000-0000-000000000102', '00000000-0000-0000-0000-000000000202', 'OWNER'),
 ('00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000203', 'VIEWER');

GRANT USAGE ON SCHEMA auth TO authenticated;
GRANT SELECT ON public.organization_members TO authenticated, service_role;
GRANT UPDATE ON public.organization_members TO service_role;
SET ROLE service_role;
DO $$
DECLARE
  t text;
  i int := 0;
  state jsonb;
  reply jsonb;
  original_id text;
  tenant constant text := '00000000-0000-0000-0000-000000000101';
  actor constant text := '00000000-0000-0000-0000-000000000201';
BEGIN
  FOREACH t IN ARRAY public.rj_interview_core_tables() LOOP
    i := i + 1;
    IF right(t, 2)::integer <> i THEN RAISE EXCEPTION 'Wrong feature mapping for %', t; END IF;
    state := jsonb_build_object(
      'tenant_id', tenant, 'actor_id', actor, 'idempotency_key', 'all-tables-replay',
      'id', CASE WHEN i <= 70 THEN gen_random_uuid()::text ELSE 'record_' || gen_random_uuid() END,
      'status', 'COMPLETED', 'payload_json', jsonb_build_object('private', true), 'audit_checksum', 'db-integrity'
    );
    reply := public.rj_interview_core_insert_with_usage(t, state, 2, 'test.all', 'original');
    original_id := reply->'row'->>'id';
    IF original_id IS DISTINCT FROM state->>'id' OR (reply->>'replayed')::boolean
       OR reply->'row' ? 'create_request_fingerprint' THEN
      RAISE EXCEPTION 'Invalid create response for %', t;
    END IF;
    IF i > 70 AND reply->'row'->>'feature_id' IS DISTINCT FROM 'R04-F' || i THEN
      RAISE EXCEPTION 'Missing feature ID for %', t;
    END IF;
    reply := public.rj_interview_core_insert_with_usage(t,
      state || jsonb_build_object('id', gen_random_uuid()), 2, 'test.all', 'original');
    IF original_id IS DISTINCT FROM reply->'row'->>'id' OR reply->>'replayed' IS DISTINCT FROM 'true' THEN
      RAISE EXCEPTION 'Retry lost original row in %', t;
    END IF;
    BEGIN
      PERFORM public.rj_interview_core_insert_with_usage(t, state, 3, 'test.all', 'original');
      RAISE EXCEPTION 'Changed units passed replay for %', t;
    EXCEPTION WHEN SQLSTATE 'P0409' THEN NULL;
    END;
    BEGIN
      PERFORM public.rj_interview_core_insert_with_usage(t,
        state || '{"actor_id":"00000000-0000-0000-0000-000000000203"}', 2, 'test.all', 'original');
      RAISE EXCEPTION 'Viewer wrote to %', t;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
      PERFORM public.rj_interview_core_insert_with_usage(t,
        state || '{"idempotency_key":"rollback","id":"00000000-1000-0000-0000-000000000901"}',
        0, 'test.all', 'invalid');
      RAISE EXCEPTION 'Invalid charge passed in %', t;
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    EXECUTE format('SELECT to_jsonb(s) FROM public.%I s WHERE idempotency_key = $1', t)
      INTO reply USING 'rollback';
    IF reply IS NOT NULL THEN RAISE EXCEPTION 'Orphan state in %', t; END IF;
  END LOOP;
  IF i <> 80 OR (SELECT count(*) FROM public.rj_interview_core_usage_ledger
    WHERE event_type = 'test.all') <> 80 OR (SELECT count(*) FROM public.rj_interview_core_usage_ledger
    WHERE event_type = 'test.all' AND external_resource_id IS NOT NULL) <> 10 THEN
    RAISE EXCEPTION 'Wrong number of charges or external references';
  END IF;
END $$;
RESET ROLE;

SET ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000201"}', false);
DO $$
DECLARE
  t text;
  n bigint;
  checked integer := 0;
BEGIN
  FOR t IN SELECT table_name FROM information_schema.columns
    WHERE table_schema = 'public' AND column_name = 'actor_id'
      AND table_name ~ '^rj_interview_.+_f[0-9]{2}$'
  LOOP
    IF has_column_privilege(t, 'payload_json', 'SELECT') OR
       has_column_privilege(t, 'idempotency_key', 'SELECT') OR
       has_table_privilege(t, 'INSERT,UPDATE,DELETE') OR
       has_column_privilege('anon', t, 'id', 'SELECT') THEN
      RAISE EXCEPTION 'Unsafe privileges on %', t;
    END IF;
    EXECUTE format('SELECT count(id) FROM public.%I', t) INTO n;
    IF n <> 1 THEN RAISE EXCEPTION 'Wrong visible count for % (%)', t, n; END IF;
    checked := checked + 1;
  END LOOP;
  IF checked <> 80 THEN RAISE EXCEPTION 'Only % tables tested', checked; END IF;
END $$;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000202"}', false);
DO $$
BEGIN
  IF EXISTS (SELECT id FROM public.rj_interview_blind_score_lock_f71) THEN
    RAISE EXCEPTION 'Cross-tenant activity exposed';
  END IF;
END $$;
RESET ROLE;

-- Disposable v1 contract for the live assessment and score controls.
CREATE TABLE IF NOT EXISTS public.projects(id uuid PRIMARY KEY, "organizationId" uuid REFERENCES public.organizations ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS public.interviews(id uuid PRIMARY KEY,"projectId" uuid REFERENCES public.projects,
  "isActive" boolean DEFAULT false,"assessmentCriteria" jsonb,title text);
CREATE TABLE IF NOT EXISTS public.questions(id uuid PRIMARY KEY,"interviewId" uuid REFERENCES public.interviews,"text" text);
CREATE TABLE IF NOT EXISTS public.sessions(id uuid PRIMARY KEY,"interviewId" uuid REFERENCES public.interviews,
  summary text, insights jsonb, themes text[], sentiment jsonb);
GRANT SELECT,INSERT,UPDATE,DELETE ON public.interviews,public.projects,public.questions,public.sessions TO service_role;
