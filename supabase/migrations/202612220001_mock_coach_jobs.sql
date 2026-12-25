-- R04-F01 durable create intents. Only trusted server callers can enqueue/claim/finish.
CREATE TABLE IF NOT EXISTS public.rj_interview_mock_coach_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL,
  idempotency_key text NOT NULL,
  request_fingerprint text NOT NULL,
  input_json jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','completed','failed')),
  lease_id uuid,
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(),
  error_code text,
  session_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,idempotency_key)
);
ALTER TABLE public.rj_interview_mock_coach_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rj_interview_mock_coach_jobs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.rj_interview_mock_coach_jobs TO service_role;
CREATE INDEX IF NOT EXISTS rj_mock_coach_jobs_ready ON public.rj_interview_mock_coach_jobs
  (available_at, created_at) WHERE status IN ('pending','running');

CREATE OR REPLACE FUNCTION public.rj_mock_coach_enqueue(p_tenant uuid, p_actor uuid, p_key text,
  p_fingerprint text, p_input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE j public.rj_interview_mock_coach_jobs;
BEGIN
  IF p_key IS NULL OR length(p_key) NOT BETWEEN 1 AND 256 OR p_fingerprint IS NULL
    OR length(p_fingerprint) <> 64 OR jsonb_typeof(p_input) IS DISTINCT FROM 'object'
    OR octet_length(p_input::text) > 65536 THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Invalid coach job input';
  END IF;
  -- Bound pending candidate input per workspace; existing exact retries do not consume slots.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text, 52201));
  SELECT * INTO j FROM public.rj_interview_mock_coach_jobs WHERE tenant_id=p_tenant AND idempotency_key=p_key;
  IF NOT FOUND AND (SELECT count(*) FROM public.rj_interview_mock_coach_jobs
    WHERE tenant_id=p_tenant AND status IN ('pending','running')) >= 128 THEN
    RAISE EXCEPTION USING ERRCODE='P0429', MESSAGE='Coach job queue is full';
  END IF;
  INSERT INTO public.rj_interview_mock_coach_jobs(tenant_id,actor_id,idempotency_key,request_fingerprint,input_json)
    VALUES(p_tenant,p_actor,p_key,p_fingerprint,p_input)
    ON CONFLICT (tenant_id,idempotency_key) DO NOTHING;
  SELECT * INTO STRICT j FROM public.rj_interview_mock_coach_jobs
    WHERE tenant_id=p_tenant AND idempotency_key=p_key;
  IF j.actor_id <> p_actor OR j.request_fingerprint <> p_fingerprint THEN
    RAISE EXCEPTION USING ERRCODE='P0409', MESSAGE='Coach job idempotency conflict';
  END IF;
  RETURN jsonb_build_object('id',j.id,'status',j.status);
END $$;

CREATE OR REPLACE FUNCTION public.rj_mock_coach_claim(p_job_id uuid DEFAULT NULL, p_lease_seconds integer DEFAULT 30)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
DECLARE j public.rj_interview_mock_coach_jobs;
BEGIN
  IF p_lease_seconds NOT BETWEEN 1 AND 60 THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Invalid lease';
  END IF;
  -- Exhausted expired jobs retain identity, but no longer retain candidate input.
  UPDATE public.rj_interview_mock_coach_jobs
    SET status='failed',input_json=NULL,lease_id=NULL,lease_until=NULL,error_code='COACH_JOB_RETRY_EXHAUSTED',updated_at=clock_timestamp()
    WHERE attempts>=5 AND (status='pending' OR (status='running' AND lease_until<=clock_timestamp()))
      AND (p_job_id IS NULL OR id=p_job_id);
  SELECT * INTO j FROM public.rj_interview_mock_coach_jobs
    WHERE (p_job_id IS NULL OR id=p_job_id) AND attempts<5
      AND available_at<=clock_timestamp() AND
      (status='pending' OR (status='running' AND lease_until<=clock_timestamp()))
    ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE public.rj_interview_mock_coach_jobs SET status='running',
    lease_id=gen_random_uuid(),lease_until=clock_timestamp()+make_interval(secs=>p_lease_seconds),
    attempts=attempts+1,updated_at=clock_timestamp() WHERE id=j.id RETURNING * INTO j;
  RETURN to_jsonb(j);
END $$;

CREATE OR REPLACE FUNCTION public.rj_mock_coach_finish(p_id uuid,p_lease uuid,p_session uuid DEFAULT NULL,
  p_error text DEFAULT NULL,p_retry boolean DEFAULT false)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
DECLARE j public.rj_interview_mock_coach_jobs;
BEGIN
  SELECT * INTO j FROM public.rj_interview_mock_coach_jobs WHERE id=p_id FOR UPDATE;
  IF NOT FOUND OR j.status<>'running' OR j.lease_id IS DISTINCT FROM p_lease
     OR j.lease_until<=clock_timestamp() THEN RETURN false; END IF;
  IF p_session IS NOT NULL THEN
    -- Verify the worker's completion points to the exact authorized, durable state.
    IF NOT EXISTS (SELECT 1 FROM public.rj_interview_core_f01_state_f01 s
      WHERE s.id=p_session AND s.tenant_id=j.tenant_id AND s.actor_id=j.actor_id
        AND s.idempotency_key=j.idempotency_key
        AND s.payload_json->>'createRequestFingerprint'=j.request_fingerprint) THEN
      RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Coach result does not match job';
    END IF;
    UPDATE public.rj_interview_mock_coach_jobs SET status='completed',session_id=p_session,
      input_json=NULL,error_code=NULL,lease_id=NULL,lease_until=NULL,updated_at=clock_timestamp() WHERE id=p_id;
  ELSIF p_retry AND j.attempts<5 THEN
    UPDATE public.rj_interview_mock_coach_jobs SET status='pending',lease_id=NULL,lease_until=NULL,
      available_at=clock_timestamp()+make_interval(secs=>least(30,2^j.attempts)::integer),
      error_code='COACH_JOB_RETRY',updated_at=clock_timestamp() WHERE id=p_id;
  ELSE
    UPDATE public.rj_interview_mock_coach_jobs SET status='failed',input_json=NULL,lease_id=NULL,lease_until=NULL,
      error_code=CASE WHEN p_error IN ('INVALID_DAG','VALIDATION_ERROR','IDEMPOTENCY_CONFLICT') THEN p_error
        WHEN j.attempts>=5 THEN 'COACH_JOB_RETRY_EXHAUSTED' ELSE 'COACH_JOB_FAILED' END,
      updated_at=clock_timestamp() WHERE id=p_id;
  END IF;
  RETURN true;
END $$;

REVOKE ALL ON FUNCTION public.rj_mock_coach_enqueue(uuid,uuid,text,text,jsonb) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.rj_mock_coach_claim(uuid,integer) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.rj_mock_coach_finish(uuid,uuid,uuid,text,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rj_mock_coach_enqueue(uuid,uuid,text,text,jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.rj_mock_coach_claim(uuid,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.rj_mock_coach_finish(uuid,uuid,uuid,text,boolean) TO service_role;
