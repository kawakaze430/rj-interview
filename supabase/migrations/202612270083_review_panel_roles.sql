-- Part of #2 (R04-F65). Derived panel roles do not change organization roles.
CREATE TABLE IF NOT EXISTS public.rj_panel_changes (
 sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 workspace uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
 trainee uuid NOT NULL,
 track text NOT NULL,
 revision bigint NOT NULL,
 valid_until timestamptz,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 delivered_at timestamptz
);
ALTER TABLE public.rj_panel_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rj_panel_changes FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,UPDATE(delivered_at) ON public.rj_panel_changes TO service_role;
CREATE INDEX IF NOT EXISTS rj_panel_pending ON public.rj_panel_changes(workspace,sequence) WHERE delivered_at IS NULL;
CREATE OR REPLACE FUNCTION public.rj_record_panel_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v jsonb:=NEW.payload_json->'value';
BEGIN
 IF NEW.payload_json->>'format' IS DISTINCT FROM 'review.v1' THEN RETURN NEW; END IF;
 IF (v->>'expires') IS DISTINCT FROM (OLD.payload_json #>> '{value,expires}') THEN
  INSERT INTO public.rj_panel_changes(workspace,trainee,track,revision,valid_until)
   VALUES(NEW.tenant_id::uuid,(v->>'trainee')::uuid,v->>'track',NEW.version,
     to_timestamp((v->>'expires')::bigint/1000.0));
 END IF;
 RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.rj_record_panel_change() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS panel_role_change ON public.rj_interview_shadow_calibration_f65;
CREATE TRIGGER panel_role_change AFTER UPDATE ON public.rj_interview_shadow_calibration_f65
 FOR EACH ROW EXECUTE FUNCTION public.rj_record_panel_change();

-- An R18 reader must still evaluate live membership on every booking.
CREATE OR REPLACE FUNCTION public.rj_panel_change_on_membership() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF TG_OP='UPDATE' AND NEW.role=OLD.role AND NEW."workspaceId"=OLD."workspaceId" AND NEW."userId"=OLD."userId" THEN RETURN NEW; END IF;
 IF EXISTS (SELECT FROM public.organizations WHERE id=OLD."workspaceId") THEN
  INSERT INTO public.rj_panel_changes(workspace,trainee,track,revision,valid_until)
  SELECT OLD."workspaceId", (s.payload_json #>> '{value,trainee}')::uuid, s.payload_json #>> '{value,track}', s.version,
    to_timestamp((s.payload_json #>> '{value,expires}')::bigint/1000.0)
  FROM public.rj_interview_shadow_calibration_f65 s WHERE s.tenant_id=OLD."workspaceId"::text
   AND s.payload_json->>'format'='review.v1' AND s.payload_json #>> '{value,expires}' IS NOT NULL
   AND OLD."userId"::text IN (s.actor_id::text, s.payload_json #>> '{value,trainee}');
 END IF;
 RETURN OLD;
END; $$;
REVOKE ALL ON FUNCTION public.rj_panel_change_on_membership() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS panel_role_membership ON public.organization_members;
CREATE TRIGGER panel_role_membership AFTER DELETE OR UPDATE ON public.organization_members
 FOR EACH ROW EXECUTE FUNCTION public.rj_panel_change_on_membership();

INSERT INTO public.rj_panel_changes(workspace,trainee,track,revision,valid_until)
 SELECT s.tenant_id::uuid,(s.payload_json #>> '{value,trainee}')::uuid,s.payload_json #>> '{value,track}',s.version,
   to_timestamp((s.payload_json #>> '{value,expires}')::bigint/1000.0)
 FROM public.rj_interview_shadow_calibration_f65 s WHERE s.payload_json->>'format'='review.v1'
 AND s.payload_json #>> '{value,expires}' IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM public.rj_panel_changes c WHERE c.workspace=s.tenant_id::uuid
   AND c.trainee::text=s.payload_json #>> '{value,trainee}' AND c.track=s.payload_json #>> '{value,track}');

DO $$
BEGIN
 IF to_regclass('storage.buckets') IS NOT NULL THEN
  INSERT INTO storage.buckets(id,name,public) VALUES ('calibration-vault','calibration-vault',false)
    ON CONFLICT(id) DO NOTHING;
  IF EXISTS (SELECT FROM storage.buckets WHERE id='calibration-vault' AND public) THEN
    RAISE EXCEPTION 'Calibration vault must be private';
  END IF;
 END IF;
END; $$;
