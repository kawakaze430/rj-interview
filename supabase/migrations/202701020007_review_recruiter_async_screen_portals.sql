-- Part of #1 (R04-F07). Keep the state revision and charge in a single transaction.
CREATE INDEX IF NOT EXISTS r04_f07_private_page ON public.rj_interview_core_f07_state_f07
 (tenant_id,actor_id,updated_at DESC,id);

CREATE OR REPLACE FUNCTION public.r04_f07_change(
 p_tenant uuid,p_actor uuid,p_id uuid,p_version integer,p_body jsonb,p_digest text
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
 PERFORM 1 FROM public.organization_members m WHERE m."workspaceId"=p_tenant AND m."userId"=p_actor
   AND (m.role::text IN ('OWNER','ADMIN') OR (p_body IS NOT NULL AND m.role::text='MEMBER')) FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Permission denied' USING ERRCODE='42501'; END IF;
 IF p_body IS NULL THEN
   DELETE FROM public.rj_interview_core_f07_state_f07 s WHERE s.tenant_id=p_tenant AND s.actor_id=p_actor AND s.id=p_id
     AND s.version=p_version RETURNING jsonb_build_object('id',s.id) INTO result;
 ELSE
   UPDATE public.rj_interview_core_f07_state_f07 s SET version=s.version+1,payload_json=p_body,audit_checksum=p_digest,
     updated_at=now(),status=CASE WHEN (p_body->>'degradedMode')::boolean THEN 'DEGRADED' ELSE 'COMPLETED' END
     WHERE s.tenant_id=p_tenant AND s.actor_id=p_actor AND s.id=p_id AND s.version=p_version
     RETURNING to_jsonb(s)-'create_request_fingerprint' INTO result;
 END IF;
 IF result IS NULL THEN RAISE EXCEPTION 'Version conflict' USING ERRCODE='P0409'; END IF;
 INSERT INTO public.rj_interview_core_usage_ledger
 (tenant_id,actor_id,feature_id,resource_id,units_consumed,event_type,audit_checksum)
 VALUES(p_tenant,p_actor,'R04-F07',p_id,1,'com.vitatalent.r04.recruiter_async_screen_portals.v1'||
 CASE WHEN p_body IS NULL THEN '.deleted' ELSE '.updated' END,p_digest);
 RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.r04_f07_change(uuid,uuid,uuid,integer,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.r04_f07_change(uuid,uuid,uuid,integer,jsonb,text) TO service_role;

CREATE TABLE IF NOT EXISTS public.r04_portal_delivery (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  portal uuid NOT NULL REFERENCES public.rj_interview_core_f07_state_f07(id) ON DELETE CASCADE,
  revision integer NOT NULL,
  attempt integer NOT NULL DEFAULT 0,
  due timestamptz NOT NULL,
  lease uuid, expires timestamptz, result integer,
  phase text NOT NULL DEFAULT 'queued' CHECK(phase IN ('queued','leased','sent','dead')),
  UNIQUE(portal, revision)
);
CREATE INDEX IF NOT EXISTS r04_portal_due ON public.r04_portal_delivery(due) WHERE phase IN ('queued','leased');
ALTER TABLE public.r04_portal_delivery ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.r04_portal_delivery FROM PUBLIC, anon, authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.r04_portal_delivery TO service_role;

CREATE OR REPLACE FUNCTION public.r04_enqueue_portal() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 UPDATE public.r04_portal_delivery SET phase='dead',lease=NULL
   WHERE portal=NEW.id AND phase IN ('queued','leased');
 IF NEW.payload_json->>'targetWebhookUrl' IS NOT NULL AND NEW.payload_json->>'portalStatus' IN ('ACTIVE','RETRY_QUEUED') THEN
   INSERT INTO public.r04_portal_delivery(portal,revision,due)
     VALUES (NEW.id,NEW.version,greatest(now(),(NEW.payload_json#>>'{deliveryAttempts,0,scheduledAt}')::timestamptz))
     ON CONFLICT (portal,revision) DO NOTHING;
 END IF;
 RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS r04_enqueue_portal ON public.rj_interview_core_f07_state_f07;
CREATE TRIGGER r04_enqueue_portal AFTER INSERT OR UPDATE OF version ON public.rj_interview_core_f07_state_f07
 FOR EACH ROW EXECUTE FUNCTION public.r04_enqueue_portal();

CREATE OR REPLACE FUNCTION public.r04_claim_portals() RETURNS SETOF jsonb
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
 WITH selected AS (
   SELECT d.id, p.tenant_id, p.payload_json, p.audit_checksum, p.actor_id
   FROM public.r04_portal_delivery d JOIN public.rj_interview_core_f07_state_f07 p
     ON p.id=d.portal AND p.version=d.revision
   WHERE d.due<=now() AND (d.phase='queued' OR (d.phase='leased' AND d.expires<=now()))
   ORDER BY d.due LIMIT 32 FOR UPDATE OF d SKIP LOCKED
 )
 UPDATE public.r04_portal_delivery d SET lease=gen_random_uuid(),expires=now()+interval '45 seconds',
   attempt=d.attempt+1,phase='leased'
 FROM selected s WHERE d.id=s.id RETURNING to_jsonb(d)||jsonb_build_object(
   'tenant',s.tenant_id,'payload',s.payload_json,'checksum',s.audit_checksum,
   'active',EXISTS(SELECT 1 FROM public.organization_members m WHERE m."workspaceId"=s.tenant_id
      AND m."userId"=s.actor_id AND m.role::text IN ('OWNER','ADMIN','MEMBER')));
$$;
REVOKE ALL ON FUNCTION public.r04_claim_portals() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.r04_claim_portals() TO service_role;
