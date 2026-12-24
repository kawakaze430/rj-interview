-- Preserve text tenant keys on F16-F80. Canonical UUIDs are registered on
-- organization creation. Only the migration owner may map a legacy alias.
CREATE TABLE IF NOT EXISTS public.rj_interview_workspace_keys (
  tenant_key text PRIMARY KEY CHECK (btrim(tenant_key) <> ''),
  workspace_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  CONSTRAINT canonical_uuid_owner CHECK (
    tenant_key !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR tenant_key = workspace_id::text
  )
);
CREATE INDEX IF NOT EXISTS rj_workspace_keys_by_owner
  ON public.rj_interview_workspace_keys(workspace_id);
ALTER TABLE public.rj_interview_workspace_keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rj_interview_workspace_keys FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.rj_interview_workspace_keys TO service_role;

CREATE OR REPLACE FUNCTION public.rj_interview_register_workspace()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.rj_interview_workspace_keys (tenant_key, workspace_id)
  VALUES (NEW.id::text, NEW.id);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.rj_interview_register_workspace()
  FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS rj_interview_register_workspace ON public.organizations;
CREATE TRIGGER rj_interview_register_workspace
  AFTER INSERT ON public.organizations
  FOR EACH ROW EXECUTE FUNCTION public.rj_interview_register_workspace();

INSERT INTO public.rj_interview_workspace_keys (tenant_key, workspace_id)
SELECT id::text, id FROM public.organizations ON CONFLICT (tenant_key) DO NOTHING;
