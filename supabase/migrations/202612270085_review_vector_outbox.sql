-- Part of #2 (R04-F78). Immutable axis definitions, non-overlapping samples, durable corrections.
CREATE TABLE IF NOT EXISTS public.rj_vector_baseline (
 workspace uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
 revision uuid NOT NULL, axes jsonb NOT NULL, PRIMARY KEY (workspace,revision)
);
CREATE TABLE IF NOT EXISTS public.rj_drift_sample (
 workspace uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
 fingerprint text NOT NULL, cohort uuid NOT NULL, PRIMARY KEY(workspace,fingerprint)
);
CREATE TABLE IF NOT EXISTS public.rj_drift_outbox (
 workspace uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
 record_id uuid NOT NULL, revision integer NOT NULL, destination text NOT NULL CHECK(destination IN ('R07','R37')),
 sent_at timestamptz, PRIMARY KEY(workspace,record_id,revision,destination)
);
ALTER TABLE public.rj_vector_baseline ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rj_drift_sample ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rj_drift_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rj_vector_baseline,public.rj_drift_sample,public.rj_drift_outbox FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,UPDATE(sent_at) ON public.rj_drift_outbox TO service_role;

CREATE OR REPLACE FUNCTION public.rj_enqueue_drift() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE org uuid:=NEW.tenant_id::uuid; v jsonb:=NEW.payload_json->'value'; ref uuid;
BEGIN
 IF NEW.payload_json->>'format' IS DISTINCT FROM 'review.v1' THEN RETURN NEW; END IF;
 ref:=(v->>'baselineRevision')::uuid;
 INSERT INTO public.rj_vector_baseline VALUES(org,ref,coalesce(v->'rubric','{}'::jsonb)) ON CONFLICT DO NOTHING;
 IF NOT EXISTS (SELECT FROM public.rj_vector_baseline WHERE workspace=org AND revision=ref AND axes=coalesce(v->'rubric','{}'::jsonb)) THEN
   RAISE EXCEPTION 'Changed rubric' USING ERRCODE='P0409';
 END IF;
 INSERT INTO public.rj_drift_sample(workspace,fingerprint,cohort)
   SELECT org,x.value,(v->>'cohort')::uuid FROM jsonb_each_text(v->'fingerprints') x ORDER BY x.value ON CONFLICT DO NOTHING;
 IF EXISTS(SELECT FROM jsonb_each_text(v->'fingerprints') x JOIN public.rj_drift_sample s
   ON s.workspace=org AND s.fingerprint=x.value WHERE s.cohort<>(v->>'cohort')::uuid) THEN
   RAISE EXCEPTION 'Overlapping sample' USING ERRCODE='P0409';
 END IF;
 INSERT INTO public.rj_drift_outbox VALUES(org,NEW.id::uuid,NEW.version,'R07',NULL),(org,NEW.id::uuid,NEW.version,'R37',NULL);
 RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.rj_enqueue_drift() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS enqueue_drift ON public.rj_interview_longitudinal_talent_graph_f78;
CREATE TRIGGER enqueue_drift AFTER INSERT OR UPDATE ON public.rj_interview_longitudinal_talent_graph_f78
 FOR EACH ROW EXECUTE FUNCTION public.rj_enqueue_drift();
