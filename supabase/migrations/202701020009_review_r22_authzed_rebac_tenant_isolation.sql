-- Part of #1 (R04-F09). Keep the state revision and charge in a single transaction.
CREATE INDEX IF NOT EXISTS r04_f09_private_page ON public.rj_interview_reliability_incidents_f09
 (tenant_id,actor_id,updated_at DESC,id);

CREATE OR REPLACE FUNCTION public.r04_f09_change(
 p_tenant uuid,p_actor uuid,p_id uuid,p_version integer,p_body jsonb,p_digest text
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
 PERFORM 1 FROM public.organization_members m WHERE m."workspaceId"=p_tenant AND m."userId"=p_actor
   AND (m.role::text IN ('OWNER','ADMIN') OR (p_body IS NOT NULL AND m.role::text='MEMBER')) FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Permission denied' USING ERRCODE='42501'; END IF;
 IF p_body IS NULL THEN
   DELETE FROM public.rj_interview_reliability_incidents_f09 s WHERE s.tenant_id=p_tenant AND s.actor_id=p_actor AND s.id=p_id
     AND s.version=p_version RETURNING jsonb_build_object('id',s.id) INTO result;
 ELSE
   UPDATE public.rj_interview_reliability_incidents_f09 s SET version=s.version+1,payload_json=p_body,audit_checksum=p_digest,
     updated_at=now(),status=CASE WHEN (p_body->>'degradedMode')::boolean THEN 'DEGRADED' ELSE 'COMPLETED' END
     WHERE s.tenant_id=p_tenant AND s.actor_id=p_actor AND s.id=p_id AND s.version=p_version
     RETURNING to_jsonb(s)-'create_request_fingerprint' INTO result;
 END IF;
 IF result IS NULL THEN RAISE EXCEPTION 'Version conflict' USING ERRCODE='P0409'; END IF;
 INSERT INTO public.rj_interview_core_usage_ledger
 (tenant_id,actor_id,feature_id,resource_id,units_consumed,event_type,audit_checksum)
 VALUES(p_tenant,p_actor,'R04-F09',p_id,1,'com.vitatalent.r04.r22_authzed_rebac_tenant_isolation.v1'||
 CASE WHEN p_body IS NULL THEN '.deleted' ELSE '.updated' END,p_digest);
 RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.r04_f09_change(uuid,uuid,uuid,integer,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.r04_f09_change(uuid,uuid,uuid,integer,jsonb,text) TO service_role;
