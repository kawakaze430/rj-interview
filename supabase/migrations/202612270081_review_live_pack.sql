-- Part of #2 (R04-F54). The first explicit binding enrolls the workspace.
CREATE TABLE IF NOT EXISTS public.rj_pack_workspaces (
 workspace uuid PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE
);
ALTER TABLE public.rj_pack_workspaces ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rj_pack_workspaces FROM PUBLIC, anon, authenticated, service_role;
CREATE UNIQUE INDEX IF NOT EXISTS rj_one_pack_per_interview ON public.rj_interview_pack_governance_f54
 (tenant_id, (payload_json #>> '{value,interviewId}')) WHERE payload_json->>'format'='review.v1';

CREATE OR REPLACE FUNCTION public.rj_pack_snapshot(p_workspace uuid,p_interview uuid)
RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 SELECT jsonb_pretty(jsonb_build_object(
   'interview', to_jsonb(i) - ARRAY['updatedAt','createdAt','userId','isActive','publicSlug','requireInvite','invitedEmails'],
   'questions', COALESCE((SELECT jsonb_agg(to_jsonb(q) - ARRAY['updatedAt','createdAt'] ORDER BY q.id)
      FROM public.questions q WHERE q."interviewId"=i.id),'[]'::jsonb)))
 FROM public.interviews i JOIN public.projects p ON p.id=i."projectId"
 WHERE i.id=p_interview AND p."organizationId"=p_workspace
$$;
REVOKE ALL ON FUNCTION public.rj_pack_snapshot(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rj_pack_snapshot(uuid,uuid) TO service_role;

-- Append-only, expiring R22 grants. Neither a workspace owner nor the client
-- can create a role by nominating an administrator in the pack.
CREATE TABLE IF NOT EXISTS public.rj_pack_role_events (
 workspace uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
 approver uuid NOT NULL,
 authority text NOT NULL CHECK (authority IN ('HR','LEGAL','BAR_RAISER')),
 revision bigint NOT NULL CHECK (revision > 0),
 expires_at timestamptz,
 received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (workspace,approver,authority,revision)
);
ALTER TABLE public.rj_pack_role_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rj_pack_role_events FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.rj_record_pack_role(
 p_workspace uuid,p_approver uuid,p_authority text,p_revision bigint,p_expires timestamptz
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE latest public.rj_pack_role_events;
BEGIN
 -- The integration worker checks R22 and calls this RPC with the source revision.
 -- Serialize with approval and execution on the same membership.
 PERFORM 1 FROM public.organization_members WHERE "workspaceId"=p_workspace
   AND "userId"=p_approver FOR UPDATE;
 IF NOT FOUND AND p_expires IS NOT NULL THEN
   RAISE EXCEPTION 'Not a workspace member' USING ERRCODE='42501';
 END IF;
 SELECT * INTO latest FROM public.rj_pack_role_events WHERE workspace=p_workspace
   AND approver=p_approver AND authority=p_authority ORDER BY revision DESC LIMIT 1;
 IF FOUND AND latest.revision=p_revision AND latest.expires_at IS NOT DISTINCT FROM p_expires THEN RETURN; END IF;
 IF latest.revision>=p_revision OR p_expires>clock_timestamp()+interval '15 minutes' THEN
   RAISE EXCEPTION 'Invalid authority revision or lease' USING ERRCODE='P0409';
 END IF;
 INSERT INTO public.rj_pack_role_events(workspace,approver,authority,revision,expires_at)
   VALUES(p_workspace,p_approver,p_authority,p_revision,p_expires);
END; $$;
REVOKE ALL ON FUNCTION public.rj_record_pack_role(uuid,uuid,text,bigint,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rj_record_pack_role(uuid,uuid,text,bigint,timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.rj_require_pack_roles(org uuid,v jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE signer text; until_time timestamptz;
BEGIN
 FOREACH signer IN ARRAY ARRAY['HR','LEGAL','BAR_RAISER'] LOOP
   PERFORM 1 FROM public.organization_members WHERE "workspaceId"=org
     AND "userId"=(v->>signer)::uuid AND role::text IN ('OWNER','ADMIN') FOR SHARE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Approver unavailable' USING ERRCODE='P0409'; END IF;
   SELECT expires_at INTO until_time FROM public.rj_pack_role_events
     WHERE workspace=org AND approver=(v->>signer)::uuid AND authority=signer
     ORDER BY revision DESC LIMIT 1;
   IF until_time IS NULL OR until_time<=clock_timestamp() THEN
     RAISE EXCEPTION 'Approval role not current' USING ERRCODE='P0409';
   END IF;
 END LOOP;
END; $$;
REVOKE ALL ON FUNCTION public.rj_require_pack_roles(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.rj_live_pack_enroll() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v jsonb := NEW.payload_json->'value'; target uuid; org uuid:=NEW.tenant_id::uuid;
BEGIN
 IF NEW.payload_json->>'format' IS DISTINCT FROM 'review.v1' THEN RETURN NEW; END IF;
 IF v #>> '{history,-1,action}' IN ('bind','approve','publish','execute') THEN
   PERFORM public.rj_require_pack_roles(org,v);
 END IF;
 IF v->>'interviewId' IS NULL THEN RETURN NEW; END IF;
 target := (v->>'interviewId')::uuid;
 IF v #>> '{history,-1,action}'='bind' THEN
   PERFORM 1 FROM public.interviews WHERE id=target AND NOT "isActive" FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Capture an inactive interview' USING ERRCODE='P0409'; END IF;
   INSERT INTO public.rj_pack_workspaces VALUES(org) ON CONFLICT DO NOTHING;
 END IF;
 IF v #>> '{history,-1,action}' <> 'revoke' AND
   (v->>'prompt') IS DISTINCT FROM public.rj_pack_snapshot(org,target) THEN
    RAISE EXCEPTION 'Capture current rubric and questions' USING ERRCODE='P0409';
 END IF;
 IF v #>> '{history,-1,action}'='revoke' THEN
   UPDATE public.interviews SET "isActive"=false WHERE id=target;
 END IF;
 RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.rj_live_pack_enroll() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS live_pack_enroll ON public.rj_interview_pack_governance_f54;
CREATE TRIGGER live_pack_enroll AFTER INSERT OR UPDATE ON public.rj_interview_pack_governance_f54
 FOR EACH ROW EXECUTE FUNCTION public.rj_live_pack_enroll();

CREATE OR REPLACE FUNCTION public.rj_require_pack(target uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE org uuid; v jsonb; signer text;
BEGIN
 SELECT p."organizationId" INTO org FROM public.interviews i JOIN public.projects p ON p.id=i."projectId"
   WHERE i.id=target FOR SHARE OF i,p;
 IF NOT EXISTS (SELECT FROM public.rj_pack_workspaces WHERE workspace=org) THEN RETURN; END IF;
 SELECT payload_json->'value' INTO v FROM public.rj_interview_pack_governance_f54
   WHERE tenant_id=org::text AND payload_json->>'format'='review.v1'
    AND payload_json #>> '{value,interviewId}'=target::text FOR SHARE;
 IF v->>'published' IS DISTINCT FROM 'true' OR v->>'prompt' IS DISTINCT FROM public.rj_pack_snapshot(org,target)
   THEN RAISE EXCEPTION 'Approved revision required' USING ERRCODE='P0409'; END IF;
 PERFORM public.rj_require_pack_roles(org,v);
 FOREACH signer IN ARRAY ARRAY['HR','LEGAL','BAR_RAISER'] LOOP
   IF v->'approvals'->>signer IS DISTINCT FROM v->>'digest' THEN
     RAISE EXCEPTION 'Approval unavailable' USING ERRCODE='P0409';
   END IF;
 END LOOP;
END; $$;
REVOKE ALL ON FUNCTION public.rj_require_pack(uuid) FROM PUBLIC,anon,authenticated,service_role;

-- All clients including the public invite path reach these table triggers.
CREATE OR REPLACE FUNCTION public.rj_guard_live_interview() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE org uuid; target uuid;
BEGIN
 IF TG_TABLE_NAME='sessions' THEN
   PERFORM public.rj_require_pack(NEW."interviewId");
 ELSIF TG_TABLE_NAME='questions' THEN
   FOR target IN SELECT DISTINCT x FROM unnest(ARRAY[
     CASE WHEN TG_OP<>'INSERT' THEN OLD."interviewId" END,
     CASE WHEN TG_OP<>'DELETE' THEN NEW."interviewId" END]) x WHERE x IS NOT NULL ORDER BY x LOOP
     PERFORM 1 FROM public.interviews i JOIN public.projects p ON p.id=i."projectId"
       JOIN public.rj_pack_workspaces w ON w.workspace=p."organizationId"
       WHERE i.id=target AND i."isActive" FOR UPDATE OF i;
     IF FOUND THEN RAISE EXCEPTION 'Unpublish before editing prompts' USING ERRCODE='P0409'; END IF;
   END LOOP;
 ELSIF TG_WHEN='BEFORE' THEN
   SELECT "organizationId" INTO org FROM public.projects WHERE id=NEW."projectId";
   IF TG_OP='INSERT' AND EXISTS (SELECT FROM public.rj_pack_workspaces WHERE workspace=org)
     THEN NEW."isActive":=false; END IF;
   IF TG_OP='UPDATE' AND OLD."projectId" IS DISTINCT FROM NEW."projectId" AND EXISTS(
      SELECT FROM public.projects p JOIN public.rj_pack_workspaces w ON w.workspace=p."organizationId"
       WHERE p.id=OLD."projectId") THEN
     RAISE EXCEPTION 'Cannot move a governed interview' USING ERRCODE='P0409';
   END IF;
 ELSIF NEW."isActive" THEN
   PERFORM public.rj_require_pack(NEW.id);
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.rj_guard_live_interview() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS pack_draft ON public.interviews;
CREATE TRIGGER pack_draft BEFORE INSERT OR UPDATE ON public.interviews FOR EACH ROW EXECUTE FUNCTION public.rj_guard_live_interview();
DROP TRIGGER IF EXISTS pack_publish ON public.interviews;
CREATE TRIGGER pack_publish AFTER INSERT OR UPDATE ON public.interviews FOR EACH ROW EXECUTE FUNCTION public.rj_guard_live_interview();
DROP TRIGGER IF EXISTS pack_questions ON public.questions;
CREATE TRIGGER pack_questions BEFORE INSERT OR UPDATE OR DELETE ON public.questions FOR EACH ROW EXECUTE FUNCTION public.rj_guard_live_interview();
DROP TRIGGER IF EXISTS pack_dispatch ON public.sessions;
CREATE TRIGGER pack_dispatch BEFORE INSERT OR UPDATE OF "interviewId" ON public.sessions FOR EACH ROW EXECUTE FUNCTION public.rj_guard_live_interview();
