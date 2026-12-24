-- Batch 7 (R04-F31..R04-F35) — Part of #1
-- Normalized PostgreSQL DDL with composite tenant indexes and RLS.

CREATE TABLE IF NOT EXISTS public.rj_interview_deployment_release_meta_f31 (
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

CREATE INDEX IF NOT EXISTS idx_rj_f31_tenant_updated
  ON public.rj_interview_deployment_release_meta_f31 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f31_tenant_status
  ON public.rj_interview_deployment_release_meta_f31 (tenant_id, status);

CREATE TABLE IF NOT EXISTS public.rj_interview_installed_extensions_f32 (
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

CREATE INDEX IF NOT EXISTS idx_rj_f32_tenant_updated
  ON public.rj_interview_installed_extensions_f32 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f32_tenant_status
  ON public.rj_interview_installed_extensions_f32 (tenant_id, status);

CREATE TABLE IF NOT EXISTS public.rj_interview_i18n_override_bundles_f33 (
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

CREATE INDEX IF NOT EXISTS idx_rj_f33_tenant_updated
  ON public.rj_interview_i18n_override_bundles_f33 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f33_tenant_status
  ON public.rj_interview_i18n_override_bundles_f33 (tenant_id, status);

CREATE TABLE IF NOT EXISTS public.rj_interview_mobile_sync_cursors_f34 (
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

CREATE INDEX IF NOT EXISTS idx_rj_f34_tenant_updated
  ON public.rj_interview_mobile_sync_cursors_f34 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f34_tenant_status
  ON public.rj_interview_mobile_sync_cursors_f34 (tenant_id, status);

CREATE TABLE IF NOT EXISTS public.rj_interview_autonomous_agent_runs_f35 (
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

CREATE INDEX IF NOT EXISTS idx_rj_f35_tenant_updated
  ON public.rj_interview_autonomous_agent_runs_f35 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f35_tenant_status
  ON public.rj_interview_autonomous_agent_runs_f35 (tenant_id, status);

ALTER TABLE public.rj_interview_deployment_release_meta_f31 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rj_interview_installed_extensions_f32 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rj_interview_i18n_override_bundles_f33 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rj_interview_mobile_sync_cursors_f34 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rj_interview_autonomous_agent_runs_f35 ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'rj_interview_deployment_release_meta_f31',
    'rj_interview_installed_extensions_f32',
    'rj_interview_i18n_override_bundles_f33',
    'rj_interview_mobile_sync_cursors_f34',
    'rj_interview_autonomous_agent_runs_f35'
  ] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', t || '_tenant_isolation', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL USING (tenant_id = current_setting(''app.tenant_id'', true)) WITH CHECK (tenant_id = current_setting(''app.tenant_id'', true));',
      t || '_tenant_isolation',
      t
    );
  END LOOP;
END $$;
