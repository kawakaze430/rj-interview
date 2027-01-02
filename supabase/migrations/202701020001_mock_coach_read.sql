-- Keep membership, workspace admission and the tenant-scoped read in one snapshot.
CREATE OR REPLACE FUNCTION public.rj_mock_coach_read(
  p_actor uuid, p_workspace uuid, p_session uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  tenant uuid;
  member_role text;
  lease jsonb;
  decision jsonb;
  session_row jsonb;
BEGIN
  BEGIN
    SELECT m."workspaceId", upper(m.role::text)
      INTO STRICT tenant, member_role
      FROM public.organization_members AS m
     WHERE m."userId" = p_actor AND (p_workspace IS NULL OR m."workspaceId" = p_workspace)
     LIMIT 2 FOR SHARE;
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RETURN NULL;
  END;
  IF tenant IS NULL OR member_role IS NULL OR member_role NOT IN ('OWNER','ADMIN','MEMBER','VIEWER') THEN
    RETURN NULL;
  END IF;

  lease := public.rj_interview_core_circuit_event(tenant, 'studio.admission', 'acquire');
  IF lease->>'epoch' IS NULL THEN RETURN jsonb_build_object('unavailable', true); END IF;
  BEGIN
    decision := public.rj_interview_core_consume_rate_bucket(tenant, 'studio.api', 60, 2, 1);
  EXCEPTION WHEN OTHERS THEN
    PERFORM public.rj_interview_core_circuit_event(tenant, 'studio.admission', 'failure', (lease->>'epoch')::uuid);
    RETURN jsonb_build_object('unavailable', true);
  END;
  PERFORM public.rj_interview_core_circuit_event(tenant, 'studio.admission', 'success', (lease->>'epoch')::uuid);
  IF decision->'allowed' = 'true'::jsonb THEN
    SELECT to_jsonb(s) - 'create_request_fingerprint' INTO session_row
      FROM public.rj_interview_core_f01_state_f01 AS s
     WHERE s.tenant_id = tenant AND s.id = p_session;
  END IF;
  RETURN jsonb_build_object('workspaceId', tenant, 'role', member_role,
                            'decision', decision, 'record', session_row);
END;
$$;
REVOKE ALL ON FUNCTION public.rj_mock_coach_read(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rj_mock_coach_read(uuid,uuid,uuid) TO service_role;
