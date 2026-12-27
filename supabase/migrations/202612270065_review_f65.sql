-- Part of #2 (R04-F65). Install after 202612270001_review_access.sql.
DROP TRIGGER IF EXISTS guard_review ON public.rj_interview_shadow_calibration_f65;
CREATE TRIGGER guard_review BEFORE INSERT OR UPDATE ON public.rj_interview_shadow_calibration_f65
  FOR EACH ROW EXECUTE FUNCTION public.rj_review_guard();
CREATE UNIQUE INDEX IF NOT EXISTS rj_f65_review_key ON public.rj_interview_shadow_calibration_f65
  (tenant_id, (payload_json->>'key')) WHERE payload_json->>'format' = 'review.v1';

-- The grant is part of the committed assessment. No separate stale role cache.
CREATE OR REPLACE FUNCTION public.rj_panel_eligible(p_tenant uuid, p_user uuid, p_track text)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
 SELECT EXISTS (
   SELECT FROM public.rj_interview_shadow_calibration_f65 s
   JOIN public.organization_members m ON m."userId" = p_user AND m."workspaceId" = p_tenant
   JOIN public.organization_members g ON g."userId"::text = s.actor_id AND g."workspaceId" = p_tenant
   WHERE s.tenant_id = p_tenant::text AND s.payload_json->>'format' = 'review.v1'
   AND m.role::text IN ('OWNER','ADMIN','MEMBER') AND g.role::text IN ('OWNER','ADMIN')
   AND s.payload_json #>> '{value,trainee}' = p_user::text
   AND s.payload_json #>> '{value,track}' = p_track
   AND (s.payload_json #>> '{value,streak}')::integer >= 3
   AND (s.payload_json #>> '{value,expires}')::bigint > extract(epoch FROM now()) * 1000
 );
$$;
REVOKE ALL ON FUNCTION public.rj_panel_eligible(uuid,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rj_panel_eligible(uuid,uuid,text) TO service_role;
