-- Part of #2 (R04-F78). Install after 202612270001_review_access.sql.
DROP TRIGGER IF EXISTS guard_review ON public.rj_interview_longitudinal_talent_graph_f78;
CREATE TRIGGER guard_review BEFORE INSERT OR UPDATE ON public.rj_interview_longitudinal_talent_graph_f78
  FOR EACH ROW EXECUTE FUNCTION public.rj_review_guard();
CREATE UNIQUE INDEX IF NOT EXISTS rj_f78_review_key ON public.rj_interview_longitudinal_talent_graph_f78
  (tenant_id, (payload_json->>'key')) WHERE payload_json->>'format' = 'review.v1';

-- The same baseline identifier must have the same definition across cohorts.
CREATE TABLE IF NOT EXISTS public.rj_drift_baselines (
  workspace_id uuid REFERENCES public.organizations(id) ON DELETE CASCADE,
  revision uuid NOT NULL, mean numeric NOT NULL, sd numeric NOT NULL CHECK (sd > 0),
  PRIMARY KEY (workspace_id, revision)
);
ALTER TABLE public.rj_drift_baselines ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rj_drift_baselines FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON public.rj_drift_baselines TO service_role;
CREATE OR REPLACE FUNCTION public.rj_pin_baseline() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v jsonb := NEW.payload_json->'value';
BEGIN
  IF NEW.payload_json->>'format' IS DISTINCT FROM 'review.v1' THEN RETURN NEW; END IF;
  INSERT INTO public.rj_drift_baselines(workspace_id, revision, mean, sd)
    VALUES (NEW.tenant_id::uuid, (v->>'baselineRevision')::uuid,
      (v->>'baselineMean')::numeric, (v->>'baselineSD')::numeric)
    ON CONFLICT DO NOTHING;
  IF NOT EXISTS (SELECT FROM public.rj_drift_baselines WHERE workspace_id = NEW.tenant_id::uuid
      AND revision = (v->>'baselineRevision')::uuid AND mean = (v->>'baselineMean')::numeric
      AND sd = (v->>'baselineSD')::numeric) THEN
    RAISE EXCEPTION 'Baseline conflict' USING ERRCODE = 'P0409';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.rj_pin_baseline() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS pin_baseline ON public.rj_interview_longitudinal_talent_graph_f78;
CREATE TRIGGER pin_baseline AFTER INSERT ON public.rj_interview_longitudinal_talent_graph_f78
  FOR EACH ROW EXECUTE FUNCTION public.rj_pin_baseline();
