-- Part of #2 (R04-F76). Install after 202612270001_review_access.sql.
DROP TRIGGER IF EXISTS guard_review ON public.rj_interview_internal_mobility_skills_f76;
CREATE TRIGGER guard_review BEFORE INSERT OR UPDATE ON public.rj_interview_internal_mobility_skills_f76
  FOR EACH ROW EXECUTE FUNCTION public.rj_review_guard();
CREATE UNIQUE INDEX IF NOT EXISTS rj_f76_review_key ON public.rj_interview_internal_mobility_skills_f76
  (tenant_id, (payload_json->>'key')) WHERE payload_json->>'format' = 'review.v1';

CREATE OR REPLACE FUNCTION public.rj_mobility_consent() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v jsonb := NEW.payload_json->'value';
BEGIN
  IF NEW.payload_json->>'format' IS DISTINCT FROM 'review.v1' THEN RETURN NEW; END IF;
  IF (v->>'shared')::boolean THEN
    PERFORM 1 FROM public.organization_members m WHERE m."workspaceId" = NEW.tenant_id::uuid
      AND m."userId" = (v->>'manager')::uuid AND m.role::text IN ('ADMIN','OWNER') FOR SHARE;
    IF NOT FOUND OR NEW.payload_json->>'by' IS DISTINCT FROM v->>'employeeId' OR
       v->'badge' = 'null'::jsonb OR (v->>'revoked')::boolean THEN
      RAISE EXCEPTION 'Consent required' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.rj_mobility_consent() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS verify_consent ON public.rj_interview_internal_mobility_skills_f76;
CREATE TRIGGER verify_consent BEFORE INSERT OR UPDATE ON public.rj_interview_internal_mobility_skills_f76
  FOR EACH ROW EXECUTE FUNCTION public.rj_mobility_consent();
