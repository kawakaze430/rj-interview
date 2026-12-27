-- Part of #2 (R04-F54). Install after 202612270001_review_access.sql.
DROP TRIGGER IF EXISTS guard_review ON public.rj_interview_pack_governance_f54;
CREATE TRIGGER guard_review BEFORE INSERT OR UPDATE ON public.rj_interview_pack_governance_f54
  FOR EACH ROW EXECUTE FUNCTION public.rj_review_guard();
CREATE UNIQUE INDEX IF NOT EXISTS rj_f54_review_key ON public.rj_interview_pack_governance_f54
  (tenant_id, (payload_json->>'key')) WHERE payload_json->>'format' = 'review.v1';

CREATE OR REPLACE FUNCTION public.rj_pack_signoff() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  pack jsonb := NEW.payload_json->'value';
  who text;
BEGIN
  IF NEW.payload_json->>'format' IS DISTINCT FROM 'review.v1' THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND ((pack->'history') - (-1) IS DISTINCT FROM OLD.payload_json #> '{value,history}'
    OR pack #>> '{history,-1,by}' IS DISTINCT FROM NEW.payload_json->>'by') THEN
    RAISE EXCEPTION 'History is immutable' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'INSERT' OR (pack->>'published')::boolean THEN
    FOREACH who IN ARRAY ARRAY['HR','LEGAL','BAR_RAISER'] LOOP
      PERFORM 1 FROM public.organization_members m WHERE m."workspaceId" = NEW.tenant_id::uuid
        AND m."userId" = (pack->>who)::uuid AND m.role::text IN ('ADMIN','OWNER') FOR SHARE;
      IF NOT FOUND OR ((pack->>'published')::boolean AND
        pack->'approvals'->>who IS DISTINCT FROM pack->>'digest') THEN
        RAISE EXCEPTION 'Active sign-off required' USING ERRCODE = '42501';
      END IF;
    END LOOP;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.rj_pack_signoff() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS verify_signoff ON public.rj_interview_pack_governance_f54;
CREATE TRIGGER verify_signoff BEFORE INSERT OR UPDATE ON public.rj_interview_pack_governance_f54
  FOR EACH ROW EXECUTE FUNCTION public.rj_pack_signoff();
