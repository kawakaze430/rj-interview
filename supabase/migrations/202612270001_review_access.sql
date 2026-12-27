-- Part of #2 (R04-F71). Database boundary for signed review workflows.
-- Existing state and the usage ledger stay in their foundation tables.
CREATE TABLE IF NOT EXISTS public.rj_review_denials (
  workspace_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL,
  feature text NOT NULL,
  blocked bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (workspace_id, actor_id, feature)
);
ALTER TABLE public.rj_review_denials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rj_review_denials FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.rj_review_denials TO service_role;

-- Membership is checked again in the statement that commits a revision. A role
-- downgrade between HTTP admission and a write cannot confer the old grant.
CREATE OR REPLACE FUNCTION public.rj_review_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  doc jsonb := NEW.payload_json;
  member_id text;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.payload_json->>'format' = 'review.v1' THEN
    IF NEW.version <> OLD.version + 1 OR NEW.tenant_id <> OLD.tenant_id OR
       NEW.actor_id <> OLD.actor_id OR NEW.id <> OLD.id OR
       doc->>'format' IS DISTINCT FROM 'review.v1' OR
       doc->>'key' IS DISTINCT FROM OLD.payload_json->>'key' OR
       NOT ((OLD.payload_json->'readers') ? (doc->>'by')) THEN
      RAISE EXCEPTION 'Invalid transition' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF doc->>'format' IS DISTINCT FROM 'review.v1' THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' AND doc->>'by' IS DISTINCT FROM NEW.actor_id::text THEN
    RAISE EXCEPTION 'Wrong actor' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.organization_members m
    WHERE m."workspaceId" = NEW.tenant_id::uuid AND m."userId" = (doc->>'by')::uuid
    AND m.role::text = doc->>'role' AND m.role::text IN ('OWNER','ADMIN','MEMBER') FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Access changed' USING ERRCODE = '42501'; END IF;
  FOR member_id IN SELECT jsonb_array_elements_text(doc->'readers') LOOP
    -- A previously invited member may have left. Reads always require live
    -- membership. Do not prevent other members from recording a withdrawal.
    IF TG_OP = 'UPDATE' AND (OLD.payload_json->'readers') ? member_id THEN CONTINUE; END IF;
    PERFORM 1 FROM public.organization_members m WHERE m."workspaceId" = NEW.tenant_id::uuid
      AND m."userId" = member_id::uuid AND m.role::text IN ('OWNER','ADMIN','MEMBER') FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Invalid participant' USING ERRCODE = '42501'; END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.rj_review_guard() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.rj_review_read(
  p_table text, p_tenant uuid, p_actor uuid, p_role text,
  p_id text, p_status text, p_query text, p_limit integer
) RETURNS SETOF jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  item jsonb;
  denied integer := 0;
  matches integer := 0;
BEGIN
  IF array_position(public.rj_interview_core_tables(), p_table) IS NULL
    OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Invalid query' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.organization_members m WHERE m."workspaceId" = p_tenant
    AND m."userId" = p_actor AND m.role::text = p_role
    AND m.role::text IN ('OWNER','ADMIN','MEMBER') FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Access changed' USING ERRCODE = '42501'; END IF;
  -- Search only the public label. A predicate on a private payload would
  -- disclose hidden evidence, even if the result itself were redacted.
  FOR item IN EXECUTE format($query$
    SELECT to_jsonb(s) - 'create_request_fingerprint' - 'idempotency_key'
    FROM public.%I s WHERE s.tenant_id::text = $1::text
      AND s.payload_json->>'format' = 'review.v1'
      AND (s.payload_json->'readers') ? $2::text
      AND ($3 IS NULL OR s.id::text = $3)
      AND ($4 IS NULL OR s.status = $4)
      AND ($5 IS NULL OR strpos(lower(s.payload_json->>'label'),lower($5)) > 0)
    ORDER BY s.updated_at DESC, s.id DESC LIMIT $6
  $query$, p_table) USING p_tenant, p_actor, p_id, p_status, p_query, p_limit LOOP
    matches := matches + 1;
    IF p_table = 'rj_interview_blind_score_lock_f71' AND
      NOT ((item #> '{payload_json,value,submissions}') ? p_actor::text) AND item->>'status' <> 'COMPLETED' THEN
      denied := denied + 1;
    END IF;
    RETURN NEXT item;
  END LOOP;
  IF matches = 0 AND p_id IS NOT NULL THEN denied := denied + 1; END IF;
  IF denied > 0 THEN
    INSERT INTO public.rj_review_denials AS d (workspace_id, actor_id, feature, blocked)
      VALUES (p_tenant, p_actor, p_table, denied)
      ON CONFLICT (workspace_id, actor_id, feature) DO UPDATE SET blocked = d.blocked + excluded.blocked;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.rj_review_read(text,uuid,uuid,text,text,text,text,integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rj_review_read(text,uuid,uuid,text,text,text,text,integer) TO service_role;

DROP TRIGGER IF EXISTS guard_review ON public.rj_interview_blind_score_lock_f71;
CREATE TRIGGER guard_review BEFORE INSERT OR UPDATE ON public.rj_interview_blind_score_lock_f71
  FOR EACH ROW EXECUTE FUNCTION public.rj_review_guard();
CREATE UNIQUE INDEX IF NOT EXISTS rj_f71_loop ON public.rj_interview_blind_score_lock_f71
  (tenant_id, (payload_json->>'key')) WHERE payload_json->>'format' = 'review.v1';

-- Preserve the panel and every submitted score, even for competing requests.
CREATE OR REPLACE FUNCTION public.rj_score_commit() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  before_loop jsonb := OLD.payload_json->'value';
  after_loop jsonb := NEW.payload_json->'value';
  reviewer text := NEW.payload_json->>'by';
BEGIN
  IF OLD.payload_json->>'format' = 'review.v1' AND (
    before_loop - 'submissions' IS DISTINCT FROM after_loop - 'submissions' OR
    NOT ((before_loop->'interviewers') ? reviewer) OR
    (before_loop->'submissions') ? reviewer OR
    NOT ((after_loop->'submissions') ? reviewer) OR
    (after_loop->'submissions') - reviewer IS DISTINCT FROM before_loop->'submissions'
  ) THEN RAISE EXCEPTION 'Score is immutable' USING ERRCODE = '42501'; END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.rj_score_commit() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS lock_score ON public.rj_interview_blind_score_lock_f71;
CREATE TRIGGER lock_score BEFORE UPDATE ON public.rj_interview_blind_score_lock_f71
  FOR EACH ROW EXECUTE FUNCTION public.rj_score_commit();
