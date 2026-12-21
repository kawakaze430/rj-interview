DO $$
DECLARE sig constant text := 'public.rj_interview_core_circuit_event(uuid,text,text,uuid)';
BEGIN
  IF has_function_privilege('anon', sig, 'EXECUTE') OR has_function_privilege('authenticated', sig, 'EXECUTE')
    THEN RAISE EXCEPTION 'Circuit events must be service only';
  END IF;
END;
$$;
SET ROLE service_role;
DO $$
DECLARE
  t constant uuid := '00000000-0000-0000-0000-000000000101';
  other_t constant uuid := '00000000-0000-0000-0000-000000000102';
  old_epoch uuid;
  probe1 uuid;
  probe2 uuid;
  denied jsonb;
BEGIN
  old_epoch := (public.rj_interview_core_circuit_event(t,'provider','acquire')->>'epoch')::uuid;
  IF old_epoch IS NULL THEN RAISE EXCEPTION 'Closed breaker should admit traffic'; END IF;
  FOR i IN 1..4 LOOP
    PERFORM public.rj_interview_core_circuit_event(t,'provider','failure',old_epoch);
  END LOOP;
  IF (public.rj_interview_core_circuit_event(t,'provider','acquire')->>'epoch')::uuid IS DISTINCT FROM old_epoch
    THEN RAISE EXCEPTION 'Breaker opened below threshold'; END IF;
  UPDATE public.rj_interview_core_circuits SET failures = ARRAY[clock_timestamp() - interval '31 seconds']
    WHERE tenant_id = t AND scope = 'provider';
  FOR i IN 1..4 LOOP
    PERFORM public.rj_interview_core_circuit_event(t,'provider','failure',old_epoch);
  END LOOP;
  IF cardinality((SELECT failures FROM public.rj_interview_core_circuits WHERE tenant_id = t AND scope = 'provider')) <> 4
    THEN RAISE EXCEPTION 'Expired failures should not count'; END IF;
  PERFORM public.rj_interview_core_circuit_event(t,'provider','failure',old_epoch);
  denied := public.rj_interview_core_circuit_event(t,'provider','acquire');
  IF denied->>'epoch' IS NOT NULL OR coalesce((denied->>'retryAfterSeconds')::int,0) < 1
    THEN RAISE EXCEPTION 'Breaker did not open at threshold'; END IF;
  IF public.rj_interview_core_circuit_event(t,'provider','success',old_epoch)->>'applied' IS DISTINCT FROM 'false'
    OR public.rj_interview_core_circuit_event(other_t,'provider','acquire')->>'epoch' IS NULL
    OR public.rj_interview_core_circuit_event(t,'other-provider','acquire')->>'epoch' IS NULL
    THEN RAISE EXCEPTION 'Stale success or another tenant/scope interfered'; END IF;
  UPDATE public.rj_interview_core_circuits SET open_until = clock_timestamp() - interval '1 second'
    WHERE tenant_id = t AND scope = 'provider';
  probe1 := (public.rj_interview_core_circuit_event(t,'provider','acquire')->>'epoch')::uuid;
  IF probe1 IS NULL OR public.rj_interview_core_circuit_event(t,'provider','acquire')->>'epoch' IS NOT NULL
    THEN RAISE EXCEPTION 'Only one recovery probe may run'; END IF;
  UPDATE public.rj_interview_core_circuits SET probe_until = clock_timestamp() - interval '1 second'
    WHERE tenant_id = t AND scope = 'provider';
  probe2 := (public.rj_interview_core_circuit_event(t,'provider','acquire')->>'epoch')::uuid;
  IF probe2 IS NULL OR probe2 = probe1
    OR public.rj_interview_core_circuit_event(t,'provider','success',probe1)->>'applied' IS DISTINCT FROM 'false'
    THEN RAISE EXCEPTION 'Expired probe must be fenced after reassignment'; END IF;
  PERFORM public.rj_interview_core_circuit_event(t,'provider','failure',probe2);
  IF public.rj_interview_core_circuit_event(t,'provider','acquire')->>'epoch' IS NOT NULL
    THEN RAISE EXCEPTION 'Failed probe must restart cooldown'; END IF;
  UPDATE public.rj_interview_core_circuits SET open_until = clock_timestamp() - interval '1 second'
    WHERE tenant_id = t AND scope = 'provider';
  probe2 := (public.rj_interview_core_circuit_event(t,'provider','acquire')->>'epoch')::uuid;
  IF public.rj_interview_core_circuit_event(t,'provider','success',probe2)->>'applied' IS DISTINCT FROM 'true'
    OR public.rj_interview_core_circuit_event(t,'provider','acquire')->>'epoch' IS NULL
    OR public.rj_interview_core_circuit_event(t,'provider','acquire')->>'epoch' IS NULL
    THEN RAISE EXCEPTION 'Successful probe must close circuit'; END IF;
END;
$$;
RESET ROLE;
INSERT INTO public.rj_interview_core_circuits (tenant_id, scope, open_until)
VALUES ('00000000-0000-0000-0000-000000000101','race-probe',clock_timestamp() - interval '1 second');
