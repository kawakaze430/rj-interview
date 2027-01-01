-- Part of #2 (R04-F58). Install after 202612270001_review_access.sql.
DROP TRIGGER IF EXISTS guard_review ON public.rj_interview_career_ladder_maps_f58;
CREATE TRIGGER guard_review BEFORE INSERT OR UPDATE ON public.rj_interview_career_ladder_maps_f58
  FOR EACH ROW EXECUTE FUNCTION public.rj_review_guard();
CREATE UNIQUE INDEX IF NOT EXISTS rj_f58_review_key ON public.rj_interview_career_ladder_maps_f58
  (tenant_id, (payload_json->>'key')) WHERE payload_json->>'format' = 'review.v1';

-- A workspace cannot use different bars under the same ladder version.
CREATE TABLE IF NOT EXISTS public.rj_ladder_revision (
  workspace_id uuid REFERENCES public.organizations(id) ON DELETE CASCADE,
  track text NOT NULL, revision integer NOT NULL, digest text NOT NULL,
  PRIMARY KEY (workspace_id,track)
);
ALTER TABLE public.rj_ladder_revision ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rj_ladder_revision FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.rj_ladder_revision TO service_role;
CREATE OR REPLACE FUNCTION public.rj_ladder_current() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v jsonb := NEW.payload_json->'value';
BEGIN
  IF NEW.payload_json->>'format' IS DISTINCT FROM 'review.v1' THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.rj_ladder_revision AS l (workspace_id,track,revision,digest)
      VALUES (NEW.tenant_id::uuid, v->>'track', (v->>'revision')::integer, v->>'digest')
    ON CONFLICT (workspace_id,track) DO UPDATE SET revision = excluded.revision, digest = excluded.digest
      WHERE excluded.revision > l.revision;
  END IF;
  PERFORM 1 FROM public.rj_ladder_revision WHERE workspace_id = NEW.tenant_id::uuid AND track = v->>'track'
    AND digest = v->>'digest' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Stale ladder' USING ERRCODE = 'P0409'; END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.rj_ladder_current() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS check_ladder ON public.rj_interview_career_ladder_maps_f58;
CREATE TRIGGER check_ladder AFTER INSERT OR UPDATE ON public.rj_interview_career_ladder_maps_f58
  FOR EACH ROW EXECUTE FUNCTION public.rj_ladder_current();
