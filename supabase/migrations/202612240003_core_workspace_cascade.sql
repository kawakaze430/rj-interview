-- Run after registering reviewed legacy aliases. Reject unknown owners.
-- Apply in one transaction so validation errors leave no partial rollout.
DO $$
DECLARE
  state_table text;
BEGIN
  FOREACH state_table IN ARRAY public.rj_interview_core_tables() LOOP
    IF right(state_table, 2)::int <= 15 THEN CONTINUE; END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_constraint
      WHERE conrelid = format('public.%I', state_table)::regclass AND conname = 'core_workspace_owner'
    ) THEN
      EXECUTE format(
        'ALTER TABLE public.%I ADD CONSTRAINT core_workspace_owner FOREIGN KEY (tenant_id)
         REFERENCES public.rj_interview_workspace_keys(tenant_key) ON DELETE CASCADE NOT VALID',
        state_table
      );
    END IF;
    EXECUTE format('ALTER TABLE public.%I VALIDATE CONSTRAINT core_workspace_owner', state_table);
  END LOOP;
END $$;
