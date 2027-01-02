-- Part of #2 (R04-F50). Install after 202612270001_review_access.sql.
DROP TRIGGER IF EXISTS guard_review ON public.rj_interview_interviewer_coaching_f50;
CREATE TRIGGER guard_review BEFORE INSERT OR UPDATE ON public.rj_interview_interviewer_coaching_f50
  FOR EACH ROW EXECUTE FUNCTION public.rj_review_guard();
CREATE UNIQUE INDEX IF NOT EXISTS rj_f50_review_key ON public.rj_interview_interviewer_coaching_f50
  (tenant_id, (payload_json->>'key')) WHERE payload_json->>'format' = 'review.v1';
