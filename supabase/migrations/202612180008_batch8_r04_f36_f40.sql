-- Batch 8 (R04-F36..R04-F40) — Part of #1
-- Normalized PostgreSQL DDL with composite tenant indexes and RLS.

CREATE TABLE IF NOT EXISTS public.rj_interview_regional_shard_directory_f36 (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  actor_id text NOT NULL,
  idempotency_key text NOT NULL,
  status text NOT NULL CHECK (status IN ('PENDING', 'COMPLETED', 'DEGRADED', 'FAILED')),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  audit_checksum text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_rj_f36_tenant_updated
  ON public.rj_interview_regional_shard_directory_f36 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f36_tenant_status
  ON public.rj_interview_regional_shard_directory_f36 (tenant_id, status);

CREATE TABLE IF NOT EXISTS public.rj_interview_ecosystem_federation_links_f37 (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  actor_id text NOT NULL,
  idempotency_key text NOT NULL,
  status text NOT NULL CHECK (status IN ('PENDING', 'COMPLETED', 'DEGRADED', 'FAILED')),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  audit_checksum text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_rj_f37_tenant_updated
  ON public.rj_interview_ecosystem_federation_links_f37 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f37_tenant_status
  ON public.rj_interview_ecosystem_federation_links_f37 (tenant_id, status);

CREATE TABLE IF NOT EXISTS public.rj_interview_web_workspace_sessions_f38 (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  actor_id text NOT NULL,
  idempotency_key text NOT NULL,
  status text NOT NULL CHECK (status IN ('PENDING', 'COMPLETED', 'DEGRADED', 'FAILED')),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  audit_checksum text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_rj_f38_tenant_updated
  ON public.rj_interview_web_workspace_sessions_f38 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f38_tenant_status
  ON public.rj_interview_web_workspace_sessions_f38 (tenant_id, status);

CREATE TABLE IF NOT EXISTS public.rj_interview_desktop_sync_state_f39 (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  actor_id text NOT NULL,
  idempotency_key text NOT NULL,
  status text NOT NULL CHECK (status IN ('PENDING', 'COMPLETED', 'DEGRADED', 'FAILED')),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  audit_checksum text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_rj_f39_tenant_updated
  ON public.rj_interview_desktop_sync_state_f39 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f39_tenant_status
  ON public.rj_interview_desktop_sync_state_f39 (tenant_id, status);

CREATE TABLE IF NOT EXISTS public.rj_interview_platform_integration_bindings_f40 (
  id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  actor_id text NOT NULL,
  idempotency_key text NOT NULL,
  status text NOT NULL CHECK (status IN ('PENDING', 'COMPLETED', 'DEGRADED', 'FAILED')),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  audit_checksum text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_rj_f40_tenant_updated
  ON public.rj_interview_platform_integration_bindings_f40 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f40_tenant_status
  ON public.rj_interview_platform_integration_bindings_f40 (tenant_id, status);

ALTER TABLE public.rj_interview_regional_shard_directory_f36 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rj_interview_ecosystem_federation_links_f37 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rj_interview_web_workspace_sessions_f38 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rj_interview_desktop_sync_state_f39 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rj_interview_platform_integration_bindings_f40 ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'rj_interview_regional_shard_directory_f36',
    'rj_interview_ecosystem_federation_links_f37',
    'rj_interview_web_workspace_sessions_f38',
    'rj_interview_desktop_sync_state_f39',
    'rj_interview_platform_integration_bindings_f40'
  ] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', t || '_tenant_isolation', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL USING (tenant_id = current_setting(''app.tenant_id'', true)) WITH CHECK (tenant_id = current_setting(''app.tenant_id'', true));',
      t || '_tenant_isolation',
      t
    );
  END LOOP;
END $$;
