-- Part of #2 (R04-F76). Only a trusted directory and assessment worker may provision sources.
CREATE TABLE IF NOT EXISTS public.rj_mobility_sources (
 workspace uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
 assessment uuid NOT NULL, employee uuid NOT NULL, manager uuid NOT NULL,
 scores jsonb NOT NULL, vacancies jsonb NOT NULL DEFAULT '[]',
 sso_verified boolean NOT NULL DEFAULT false, expires_at timestamptz NOT NULL,
 PRIMARY KEY (workspace,assessment), CHECK(employee<>manager)
);
ALTER TABLE public.rj_mobility_sources ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rj_mobility_sources FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.rj_mobility_sources TO service_role;

CREATE TABLE IF NOT EXISTS public.rj_skill_events (
 sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, workspace uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
 assessment uuid NOT NULL, delivered_at timestamptz
);
CREATE INDEX IF NOT EXISTS rj_skill_pending ON public.rj_skill_events(workspace,sequence) WHERE delivered_at IS NULL;
ALTER TABLE public.rj_skill_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rj_skill_events FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,UPDATE(delivered_at) ON public.rj_skill_events TO service_role;

CREATE OR REPLACE FUNCTION public.rj_check_mobility_source() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v jsonb:=NEW.payload_json->'value'; org uuid:=NEW.tenant_id::uuid; ref uuid;
BEGIN
 IF NEW.payload_json->>'format' IS DISTINCT FROM 'review.v1' THEN RETURN NEW; END IF;
 ref:=(v->>'assessment')::uuid;
 IF TG_OP='INSERT' OR v->>'shared'='true' OR
    (v->'badge'<>'null'::jsonb AND OLD.payload_json #> '{value,badge}'='null'::jsonb) THEN
   PERFORM 1 FROM public.rj_mobility_sources s JOIN public.organization_members e
     ON e."workspaceId"=s.workspace AND e."userId"=s.employee
     JOIN public.organization_members m ON m."workspaceId"=s.workspace AND m."userId"=s.manager
     WHERE s.workspace=org AND s.assessment=ref AND s.sso_verified
      AND e.role::text<>'VIEWER' AND m.role::text IN ('ADMIN','OWNER')
      AND s.employee=(v->>'employeeId')::uuid AND s.manager=(v->>'manager')::uuid
      AND s.expires_at>clock_timestamp() AND s.scores=v->'skillAssessments'
      AND s.vacancies=v->'openInternalRoles' FOR SHARE OF s,e,m;
   IF NOT FOUND THEN RAISE EXCEPTION 'Directory or assessment changed' USING ERRCODE='P0409'; END IF;
 END IF;
 IF TG_OP='UPDATE' AND (v->>'shared' IS DISTINCT FROM OLD.payload_json #>> '{value,shared}'
    OR v->>'revoked' IS DISTINCT FROM OLD.payload_json #>> '{value,revoked}') THEN
   INSERT INTO public.rj_skill_events(workspace,assessment) VALUES(org,ref);
 END IF;
 RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.rj_check_mobility_source() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS verify_mobility_source ON public.rj_interview_internal_mobility_skills_f76;
CREATE TRIGGER verify_mobility_source AFTER INSERT OR UPDATE ON public.rj_interview_internal_mobility_skills_f76
 FOR EACH ROW EXECUTE FUNCTION public.rj_check_mobility_source();

CREATE OR REPLACE FUNCTION public.rj_refresh_mobility_source() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF TG_TABLE_NAME='organization_members' THEN
   INSERT INTO public.rj_skill_events(workspace,assessment)
    SELECT s.workspace,s.assessment FROM public.rj_mobility_sources s
      JOIN public.organizations o ON o.id=s.workspace
      WHERE s.workspace=OLD."workspaceId" AND OLD."userId" IN (s.employee,s.manager);
 ELSIF EXISTS(SELECT FROM public.organizations WHERE id=OLD.workspace) THEN
   INSERT INTO public.rj_skill_events(workspace,assessment) VALUES(OLD.workspace,OLD.assessment);
 END IF;
 RETURN OLD;
END; $$;
REVOKE ALL ON FUNCTION public.rj_refresh_mobility_source() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS refresh_skill_source ON public.rj_mobility_sources;
CREATE TRIGGER refresh_skill_source AFTER UPDATE OR DELETE ON public.rj_mobility_sources
 FOR EACH ROW EXECUTE FUNCTION public.rj_refresh_mobility_source();
DROP TRIGGER IF EXISTS refresh_skill_members ON public.organization_members;
CREATE TRIGGER refresh_skill_members AFTER UPDATE OR DELETE ON public.organization_members
 FOR EACH ROW EXECUTE FUNCTION public.rj_refresh_mobility_source();

-- Evaluate current consent at delivery, including when retrying an old grant.
CREATE OR REPLACE FUNCTION public.rj_shared_skill(p_org uuid,p_ref uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT jsonb_build_object('badge',r.payload_json #> '{value,badge}','expires',s.expires_at)
 FROM public.rj_interview_internal_mobility_skills_f76 r
 JOIN public.rj_mobility_sources s ON s.workspace=p_org AND s.assessment=p_ref
 JOIN public.organization_members e ON e."workspaceId"=p_org AND e."userId"=s.employee
 JOIN public.organization_members m ON m."workspaceId"=p_org AND m."userId"=s.manager
 WHERE r.tenant_id=p_org::text AND r.payload_json->>'format'='review.v1'
 AND r.payload_json #>> '{value,assessment}'=p_ref::text AND r.payload_json #>> '{value,shared}'='true'
 AND r.payload_json #>> '{value,revoked}'='false' AND s.sso_verified AND s.expires_at>now()
 AND r.payload_json #>> '{value,manager}'=s.manager::text AND r.payload_json #>> '{value,employeeId}'=s.employee::text
 AND r.payload_json #> '{value,skillAssessments}'=s.scores AND e.role::text<>'VIEWER' AND m.role::text IN ('OWNER','ADMIN')
$$;
REVOKE ALL ON FUNCTION public.rj_shared_skill(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rj_shared_skill(uuid,uuid) TO service_role;
