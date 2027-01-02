-- Part of #1 (R04-F06). Optional private, curated question sources.
CREATE TABLE IF NOT EXISTS public.r04_f06_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL,
  competency text NOT NULL CHECK (competency ~ '^[a-z0-9_]{1,128}$'),
  dimension text NOT NULL CHECK (dimension IN ('SITUATION','TASK','ACTION','RESULT')),
  question text NOT NULL CHECK (length(btrim(question)) BETWEEN 1 AND 600),
  rationale text NOT NULL CHECK (length(btrim(rationale)) BETWEEN 1 AND 512),
  terms tsvector GENERATED ALWAYS AS
    (to_tsvector('simple'::regconfig, question || ' ' || rationale)) STORED
);
ALTER TABLE public.r04_f06_questions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.r04_f06_questions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.r04_f06_questions TO service_role;
CREATE INDEX IF NOT EXISTS r04_f06_question_scope ON public.r04_f06_questions(tenant_id,actor_id,competency);
CREATE INDEX IF NOT EXISTS r04_f06_question_terms ON public.r04_f06_questions USING gin(terms);
CREATE INDEX IF NOT EXISTS r04_f06_private_page ON public.rj_interview_core_f06_state_f06
  (tenant_id,actor_id,updated_at DESC,id DESC);

CREATE OR REPLACE FUNCTION public.r04_f06_probe_search(
  p_tenant uuid,p_actor uuid,p_competency text,p_terms text[],p_related text[]
) RETURNS TABLE(id uuid,competency text,dimension text,question text,rationale text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' SET work_mem = '4MB' AS $$
  WITH queries AS (
    SELECT to_tsquery('simple',string_agg(DISTINCT term,' | ')) AS q
    FROM unnest(p_terms || p_related) AS term WHERE term ~ '^[a-z0-9]{2,48}$'
  )
  SELECT s.id,s.competency,s.dimension,s.question,s.rationale
  FROM public.r04_f06_questions s CROSS JOIN queries
  WHERE s.tenant_id=p_tenant AND s.actor_id=p_actor
    AND s.competency IN (p_competency,'general') AND s.terms @@ queries.q
    AND EXISTS (SELECT 1 FROM public.organization_members m WHERE m."workspaceId"=p_tenant AND m."userId"=p_actor)
  ORDER BY ts_rank_cd(s.terms,queries.q) DESC,s.id LIMIT 64;
$$;

CREATE OR REPLACE FUNCTION public.r04_f06_mutate(
  p_tenant uuid,p_actor uuid,p_id uuid,p_version integer,p_payload jsonb,
  p_status text,p_checksum text,p_units integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  result jsonb;
BEGIN
  PERFORM 1 FROM public.organization_members m WHERE m."workspaceId"=p_tenant AND m."userId"=p_actor
    AND (m.role::text IN ('OWNER','ADMIN') OR (p_payload IS NOT NULL AND m.role::text='MEMBER')) FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Access denied' USING ERRCODE='42501'; END IF;
  IF p_payload IS NULL THEN
    DELETE FROM public.rj_interview_core_f06_state_f06 s
      WHERE s.id=p_id AND s.tenant_id=p_tenant AND s.actor_id=p_actor AND s.version=p_version
      RETURNING jsonb_build_object('id',s.id) INTO result;
  ELSE
    UPDATE public.rj_interview_core_f06_state_f06 s
      SET payload_json=p_payload, status=p_status, audit_checksum=p_checksum, version=s.version+1, updated_at=now()
      WHERE s.id=p_id AND s.tenant_id=p_tenant AND s.actor_id=p_actor AND s.version=p_version
      RETURNING to_jsonb(s) - 'create_request_fingerprint' INTO result;
  END IF;
  IF result IS NULL THEN RAISE EXCEPTION 'Stale revision' USING ERRCODE='P0409'; END IF;
  INSERT INTO public.rj_interview_core_usage_ledger
    (tenant_id,actor_id,feature_id,resource_id,units_consumed,event_type,audit_checksum)
    VALUES (p_tenant,p_actor,'R04-F06',p_id,p_units,'com.vitatalent.r04.behavioral_follow_up_probing.v1' ||
      CASE WHEN p_payload IS NULL THEN '.deleted' ELSE '' END,p_checksum);
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.r04_f06_probe_search(uuid,uuid,text,text[],text[]),
 public.r04_f06_mutate(uuid,uuid,uuid,integer,jsonb,text,text,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.r04_f06_probe_search(uuid,uuid,text,text[],text[]),
 public.r04_f06_mutate(uuid,uuid,uuid,integer,jsonb,text,text,integer) TO service_role;
