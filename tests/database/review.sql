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
