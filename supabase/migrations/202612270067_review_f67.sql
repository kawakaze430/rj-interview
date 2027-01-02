-- Part of #2 (R04-F67). Install after 202612270001_review_access.sql.
DROP TRIGGER IF EXISTS guard_review ON public.rj_interview_irt_adaptive_tests_f67;
CREATE TRIGGER guard_review BEFORE INSERT OR UPDATE ON public.rj_interview_irt_adaptive_tests_f67
  FOR EACH ROW EXECUTE FUNCTION public.rj_review_guard();
CREATE UNIQUE INDEX IF NOT EXISTS rj_f67_review_key ON public.rj_interview_irt_adaptive_tests_f67
  (tenant_id, (payload_json->>'key')) WHERE payload_json->>'format' = 'review.v1';
