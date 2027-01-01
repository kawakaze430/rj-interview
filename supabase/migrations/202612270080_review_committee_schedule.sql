-- Part of #2 (R04-F44). A plan is sealed before the first score is recorded.
CREATE TABLE IF NOT EXISTS public.rj_committee_plans (
  workspace uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  session_key text NOT NULL,
  coordinator uuid NOT NULL,
  round_ids text[] NOT NULL CHECK (cardinality(round_ids) BETWEEN 1 AND 10),
  cutoff timestamptz NOT NULL,
  PRIMARY KEY(workspace,session_key)
);
ALTER TABLE public.rj_committee_plans ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rj_committee_plans FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.rj_committee_plans TO service_role;

-- Same transaction lock orders registration, assignment and the first submission.
CREATE OR REPLACE FUNCTION public.rj_seal_committee(p_workspace uuid, p_user uuid,
 p_session text, p_rounds text[], p_cutoff timestamptz)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE ids text[]; existing public.rj_committee_plans;
BEGIN
  PERFORM 1 FROM public.organization_members WHERE "workspaceId"=p_workspace AND "userId"=p_user
    AND role::text IN ('OWNER','ADMIN') FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Admin required' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_workspace::text || p_session,44));
  SELECT * INTO existing FROM public.rj_committee_plans WHERE workspace=p_workspace AND session_key=p_session;
  IF FOUND THEN
    RETURN existing.coordinator=p_user AND existing.round_ids=p_rounds AND existing.cutoff=p_cutoff;
  END IF;
  SELECT array_agg(id::text ORDER BY id::text) INTO ids FROM public.rj_interview_blind_score_lock_f71
    WHERE tenant_id=p_workspace::text AND payload_json->>'format'='review.v1'
      AND payload_json #>> '{value,candidateSessionId}'=p_session;
  IF p_cutoff <= clock_timestamp() OR ids IS DISTINCT FROM ARRAY(SELECT unnest(p_rounds) ORDER BY 1)
    OR EXISTS (SELECT FROM public.rj_interview_blind_score_lock_f71
      WHERE tenant_id=p_workspace::text AND id::text=ANY(p_rounds) AND
      (actor_id::text<>p_user::text OR payload_json #> '{value,submissions}' <> '{}'::jsonb)) THEN
    RETURN false;
  END IF;
  INSERT INTO public.rj_committee_plans VALUES(p_workspace,p_session,p_user,p_rounds,p_cutoff);
  RETURN true;
END; $$;
REVOKE ALL ON FUNCTION public.rj_seal_committee(uuid,uuid,text,text[],timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rj_seal_committee(uuid,uuid,text,text[],timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.rj_committee_round_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE s text := NEW.payload_json #>> '{value,candidateSessionId}'; plan public.rj_committee_plans;
BEGIN
  IF NEW.payload_json->>'format' IS DISTINCT FROM 'review.v1' THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text || s,44));
  SELECT * INTO plan FROM public.rj_committee_plans WHERE workspace=NEW.tenant_id::uuid AND session_key=s;
  IF TG_TABLE_NAME='rj_interview_blind_score_lock_f71' THEN
    IF FOUND AND NOT (NEW.id::text=ANY(plan.round_ids)) THEN
      RAISE EXCEPTION 'Round list sealed' USING ERRCODE='P0409';
    END IF;
  ELSIF NOT FOUND OR plan.coordinator<>NEW.actor_id::uuid OR plan.cutoff>clock_timestamp()
    OR plan.cutoff IS DISTINCT FROM (NEW.payload_json #>> '{value,cutoff}')::timestamptz
    OR plan.round_ids IS DISTINCT FROM ARRAY(SELECT r->>'id' FROM jsonb_array_elements(NEW.payload_json #> '{value,rounds}') r) THEN
    RAISE EXCEPTION 'Schedule mismatch' USING ERRCODE='P0409';
  END IF;
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.rj_committee_round_guard() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS sealed_rounds ON public.rj_interview_blind_score_lock_f71;
CREATE TRIGGER sealed_rounds AFTER INSERT OR UPDATE ON public.rj_interview_blind_score_lock_f71
 FOR EACH ROW EXECUTE FUNCTION public.rj_committee_round_guard();
DROP TRIGGER IF EXISTS require_plan ON public.rj_interview_calibration_consensus_f44;
CREATE TRIGGER require_plan AFTER INSERT ON public.rj_interview_calibration_consensus_f44
 FOR EACH ROW EXECUTE FUNCTION public.rj_committee_round_guard();
