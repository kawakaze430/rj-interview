-- Disposable identities used by the HTTP and browser tests only.
UPDATE public.organization_members SET role = 'OWNER' WHERE "userId" = '00000000-0000-0000-0000-000000000201';
INSERT INTO public.organization_members ("workspaceId","userId",role)
 SELECT '00000000-0000-0000-0000-000000000101'::uuid,
   ('00000000-0000-0000-0000-000000000' || n)::uuid,
   CASE WHEN n IN (206,207,208) THEN 'ADMIN' ELSE 'MEMBER' END
 FROM generate_series(204,211) n;
DO $$
BEGIN
  IF has_function_privilege('authenticated','public.rj_review_read(text,uuid,uuid,text,text,text,text,integer)','EXECUTE')
    OR has_column_privilege('authenticated','public.rj_interview_blind_score_lock_f71','payload_json','SELECT')
    OR has_table_privilege('anon','public.rj_review_denials','SELECT') THEN
    RAISE EXCEPTION 'A client can bypass the server projection';
  END IF;
END;
$$;
DO $$
BEGIN
 IF has_table_privilege('authenticated','public.rj_blind_reports','SELECT')
   OR has_table_privilege('anon','public.rj_blind_reports','SELECT')
   OR has_table_privilege('service_role','public.rj_blind_reports','SELECT')
   OR has_function_privilege('authenticated','public.rj_sync_blind_session(uuid,text)','EXECUTE')
   OR NOT EXISTS (SELECT FROM pg_class WHERE oid='public.rj_blind_reports'::regclass AND relrowsecurity) THEN
   RAISE EXCEPTION 'Blind reports accessible outside managed transition';
 END IF;
END $$;

-- Existing scored session predating enrollment in governance.
INSERT INTO public.projects(id,"organizationId") VALUES('00000000-0000-0000-0000-000000000725','00000000-0000-0000-0000-000000000101');
INSERT INTO public.interviews(id,"projectId") VALUES('00000000-0000-0000-0000-000000000726','00000000-0000-0000-0000-000000000725');
INSERT INTO public.sessions(id,"interviewId",summary,insights,themes,sentiment)
 VALUES('00000000-0000-0000-0000-000000000727','00000000-0000-0000-0000-000000000726','before lock','{"score":80}',ARRAY['private'],'{"rating":3}');
