-- Batch 13 (R04-F61..R04-F65) — Part of #2
-- Normalized PostgreSQL DDL with composite tenant indexes and RLS.

CREATE TABLE IF NOT EXISTS public.rj_interview_rpo_client_workspaces_f61 (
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

CREATE INDEX IF NOT EXISTS idx_rj_f61_tenant_updated
  ON public.rj_interview_rpo_client_workspaces_f61 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f61_tenant_status
  ON public.rj_interview_rpo_client_workspaces_f61 (tenant_id, status);

CREATE TABLE IF NOT EXISTS public.rj_interview_reference_checks_f62 (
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

CREATE INDEX IF NOT EXISTS idx_rj_f62_tenant_updated
  ON public.rj_interview_reference_checks_f62 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f62_tenant_status
  ON public.rj_interview_reference_checks_f62 (tenant_id, status);

CREATE TABLE IF NOT EXISTS public.rj_interview_embedded_firmware_labs_f63 (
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

CREATE INDEX IF NOT EXISTS idx_rj_f63_tenant_updated
  ON public.rj_interview_embedded_firmware_labs_f63 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f63_tenant_status
  ON public.rj_interview_embedded_firmware_labs_f63 (tenant_id, status);

CREATE TABLE IF NOT EXISTS public.rj_interview_cefr_evaluations_f64 (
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

CREATE INDEX IF NOT EXISTS idx_rj_f64_tenant_updated
  ON public.rj_interview_cefr_evaluations_f64 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f64_tenant_status
  ON public.rj_interview_cefr_evaluations_f64 (tenant_id, status);

CREATE TABLE IF NOT EXISTS public.rj_interview_shadow_calibration_f65 (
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

CREATE INDEX IF NOT EXISTS idx_rj_f65_tenant_updated
  ON public.rj_interview_shadow_calibration_f65 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f65_tenant_status
  ON public.rj_interview_shadow_calibration_f65 (tenant_id, status);

ALTER TABLE public.rj_interview_rpo_client_workspaces_f61 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rj_interview_reference_checks_f62 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rj_interview_embedded_firmware_labs_f63 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rj_interview_cefr_evaluations_f64 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rj_interview_shadow_calibration_f65 ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'rj_interview_rpo_client_workspaces_f61',
    'rj_interview_reference_checks_f62',
    'rj_interview_embedded_firmware_labs_f63',
    'rj_interview_cefr_evaluations_f64',
    'rj_interview_shadow_calibration_f65'
  ] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', t || '_tenant_isolation', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL USING (tenant_id = current_setting(''app.tenant_id'', true)) WITH CHECK (tenant_id = current_setting(''app.tenant_id'', true));',
      t || '_tenant_isolation',
      t
    );
  END LOOP;
END $$;
