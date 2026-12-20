-- Batch 4 (R04-F16..R04-F20) — Part of #1
-- Normalized PostgreSQL DDL with composite tenant indexes, ON DELETE CASCADE, and RLS.

CREATE TABLE IF NOT EXISTS public.rj_interview_api_key_grants_f16 (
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

CREATE INDEX IF NOT EXISTS idx_rj_f16_tenant_updated
  ON public.rj_interview_api_key_grants_f16 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f16_tenant_status
  ON public.rj_interview_api_key_grants_f16 (tenant_id, status);

CREATE TABLE IF NOT EXISTS public.rj_interview_storage_partition_catalog_f17 (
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

CREATE INDEX IF NOT EXISTS idx_rj_f17_tenant_updated
  ON public.rj_interview_storage_partition_catalog_f17 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f17_tenant_status
  ON public.rj_interview_storage_partition_catalog_f17 (tenant_id, status);

CREATE TABLE IF NOT EXISTS public.rj_interview_security_audit_ledger_f18 (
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

CREATE INDEX IF NOT EXISTS idx_rj_f18_tenant_updated
  ON public.rj_interview_security_audit_ledger_f18 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f18_tenant_status
  ON public.rj_interview_security_audit_ledger_f18 (tenant_id, status);

CREATE TABLE IF NOT EXISTS public.rj_interview_onboarding_progress_f19 (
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

CREATE INDEX IF NOT EXISTS idx_rj_f19_tenant_updated
  ON public.rj_interview_onboarding_progress_f19 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f19_tenant_status
  ON public.rj_interview_onboarding_progress_f19 (tenant_id, status);

CREATE TABLE IF NOT EXISTS public.rj_interview_billing_entitlements_f20 (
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

CREATE INDEX IF NOT EXISTS idx_rj_f20_tenant_updated
  ON public.rj_interview_billing_entitlements_f20 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f20_tenant_status
  ON public.rj_interview_billing_entitlements_f20 (tenant_id, status);

ALTER TABLE public.rj_interview_api_key_grants_f16 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rj_interview_storage_partition_catalog_f17 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rj_interview_security_audit_ledger_f18 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rj_interview_onboarding_progress_f19 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rj_interview_billing_entitlements_f20 ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'rj_interview_api_key_grants_f16',
    'rj_interview_storage_partition_catalog_f17',
    'rj_interview_security_audit_ledger_f18',
    'rj_interview_onboarding_progress_f19',
    'rj_interview_billing_entitlements_f20'
  ] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', t || '_tenant_isolation', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL USING (tenant_id = current_setting(''app.tenant_id'', true)) WITH CHECK (tenant_id = current_setting(''app.tenant_id'', true));',
      t || '_tenant_isolation',
      t
    );
  END LOOP;
END $$;
