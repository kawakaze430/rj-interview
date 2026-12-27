-- Part of #2 (R04-F44). Install after 202612270001_review_access.sql.
DROP TRIGGER IF EXISTS guard_review ON public.rj_interview_calibration_consensus_f44;
CREATE TRIGGER guard_review BEFORE INSERT OR UPDATE ON public.rj_interview_calibration_consensus_f44
  FOR EACH ROW EXECUTE FUNCTION public.rj_review_guard();
CREATE UNIQUE INDEX IF NOT EXISTS rj_f44_review_key ON public.rj_interview_calibration_consensus_f44
  (tenant_id, (payload_json->>'key')) WHERE payload_json->>'format' = 'review.v1';

CREATE OR REPLACE FUNCTION public.rj_commit_vote() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  prior jsonb := OLD.payload_json->'value';
  proposed jsonb := NEW.payload_json->'value';
  voter text := NEW.payload_json->>'by';
BEGIN
  IF OLD.payload_json->>'format' = 'review.v1' AND (
    (prior - 'votes') IS DISTINCT FROM (proposed - 'votes') OR
    (proposed->'votes') - (-1) IS DISTINCT FROM prior->'votes' OR
    proposed #>> '{votes,-1,by}' IS DISTINCT FROM voter OR
    NOT ((prior->'voters') ? voter) OR
    EXISTS (SELECT FROM jsonb_array_elements(prior->'votes') v WHERE v->>'by' = voter)
  ) THEN RAISE EXCEPTION 'Votes are append-only' USING ERRCODE = '42501'; END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.rj_commit_vote() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS lock_votes ON public.rj_interview_calibration_consensus_f44;
CREATE TRIGGER lock_votes BEFORE UPDATE ON public.rj_interview_calibration_consensus_f44
 FOR EACH ROW EXECUTE FUNCTION public.rj_commit_vote();
