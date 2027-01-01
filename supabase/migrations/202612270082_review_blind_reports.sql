-- Part of #2 (R04-F71). Quarantine the actual session report, including
-- existing results and analysis regenerated during a blind assessment.
CREATE TABLE IF NOT EXISTS public.rj_blind_reports (
 session_id uuid PRIMARY KEY REFERENCES public.sessions(id) ON DELETE CASCADE,
 workspace uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
 summary text, insights jsonb, themes text[], sentiment jsonb
);
ALTER TABLE public.rj_blind_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rj_blind_reports FROM PUBLIC,anon,authenticated,service_role;

CREATE INDEX IF NOT EXISTS rj_f71_open_session ON public.rj_interview_blind_score_lock_f71
 (tenant_id,lower(payload_json #>> '{value,candidateSessionId}')) WHERE status <> 'COMPLETED'
 AND payload_json->>'format'='review.v1';

CREATE OR REPLACE FUNCTION public.rj_hide_live_scores() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF EXISTS(SELECT FROM public.rj_blind_reports WHERE session_id=OLD.id) THEN
   IF NEW.id<>OLD.id OR NEW."interviewId"<>OLD."interviewId" THEN
     RAISE EXCEPTION 'Active blind assessment' USING ERRCODE='42501';
   END IF;
   IF NEW.insights IS NOT NULL OR NEW.summary IS NOT NULL OR NEW.sentiment IS NOT NULL OR
       coalesce(cardinality(NEW.themes),0)>0 THEN
     UPDATE public.rj_blind_reports SET summary=NEW.summary,insights=NEW.insights,
       sentiment=NEW.sentiment,themes=NEW.themes WHERE session_id=OLD.id;
   END IF;
   NEW.summary:=NULL; NEW.insights:=NULL; NEW.sentiment:=NULL; NEW.themes:='{}';
 END IF;
 RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.rj_hide_live_scores() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS hide_live_scores ON public.sessions;
CREATE TRIGGER hide_live_scores BEFORE UPDATE ON public.sessions
 FOR EACH ROW EXECUTE FUNCTION public.rj_hide_live_scores();

CREATE OR REPLACE FUNCTION public.rj_sync_blind_session(org uuid, reference text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s public.sessions; saved public.rj_blind_reports;
BEGIN
 -- Legacy text references are standalone Studio assessments.
 IF reference IS NULL OR reference !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN RETURN; END IF;
 SELECT ss.* INTO s FROM public.sessions ss
   JOIN public.interviews i ON i.id=ss."interviewId" JOIN public.projects p ON p.id=i."projectId"
   WHERE ss.id=reference::uuid AND p."organizationId"=org FOR UPDATE OF ss;
 IF NOT FOUND THEN RAISE EXCEPTION 'Session unavailable' USING ERRCODE='42501'; END IF;
 IF EXISTS (SELECT FROM public.rj_interview_blind_score_lock_f71
   WHERE tenant_id=org::text AND payload_json->>'format'='review.v1'
     AND lower(payload_json #>> '{value,candidateSessionId}')=lower(reference) AND status<>'COMPLETED') THEN
   INSERT INTO public.rj_blind_reports(session_id,workspace,summary,insights,themes,sentiment)
     VALUES(s.id,org,s.summary,s.insights,s.themes,s.sentiment) ON CONFLICT DO NOTHING;
   IF FOUND THEN UPDATE public.sessions SET summary=NULL,insights=NULL,themes='{}',sentiment=NULL WHERE id=s.id; END IF;
 ELSE
   DELETE FROM public.rj_blind_reports WHERE session_id=s.id AND workspace=org RETURNING * INTO saved;
   IF FOUND THEN
     UPDATE public.sessions SET summary=saved.summary,insights=saved.insights,themes=saved.themes,sentiment=saved.sentiment WHERE id=s.id;
   END IF;
 END IF;
END; $$;
REVOKE ALL ON FUNCTION public.rj_sync_blind_session(uuid,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.rj_apply_blind_lock() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NEW.payload_json->>'format'='review.v1' THEN
   PERFORM public.rj_sync_blind_session(NEW.tenant_id::uuid,NEW.payload_json #>> '{value,candidateSessionId}');
 END IF;
 RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.rj_apply_blind_lock() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS sync_blind_lock ON public.rj_interview_blind_score_lock_f71;
CREATE TRIGGER sync_blind_lock AFTER INSERT OR UPDATE ON public.rj_interview_blind_score_lock_f71
 FOR EACH ROW EXECUTE FUNCTION public.rj_apply_blind_lock();
DO $$
DECLARE entry record;
BEGIN
 FOR entry IN SELECT DISTINCT tenant_id, payload_json #>> '{value,candidateSessionId}' AS ref
   FROM public.rj_interview_blind_score_lock_f71 WHERE status<>'COMPLETED' AND payload_json->>'format'='review.v1'
 LOOP
   PERFORM public.rj_sync_blind_session(entry.tenant_id::uuid,entry.ref);
 END LOOP;
END; $$;
