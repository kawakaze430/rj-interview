-- Batch 14 (R04-F66..R04-F70) — Part of #2
-- Normalized PostgreSQL DDL with composite tenant indexes and RLS.

CREATE TABLE IF NOT EXISTS public.rj_interview_keystroke_forensics_f66 (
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

CREATE INDEX IF NOT EXISTS idx_rj_f66_tenant_updated
  ON public.rj_interview_keystroke_forensics_f66 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f66_tenant_status
  ON public.rj_interview_keystroke_forensics_f66 (tenant_id, status);

CREATE TABLE IF NOT EXISTS public.rj_interview_irt_adaptive_tests_f67 (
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

CREATE INDEX IF NOT EXISTS idx_rj_f67_tenant_updated
  ON public.rj_interview_irt_adaptive_tests_f67 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f67_tenant_status
  ON public.rj_interview_irt_adaptive_tests_f67 (tenant_id, status);

CREATE TABLE IF NOT EXISTS public.rj_interview_regional_pinning_f68 (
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

CREATE INDEX IF NOT EXISTS idx_rj_f68_tenant_updated
  ON public.rj_interview_regional_pinning_f68 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f68_tenant_status
  ON public.rj_interview_regional_pinning_f68 (tenant_id, status);

CREATE TABLE IF NOT EXISTS public.rj_interview_cx_deescalation_sims_f69 (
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

CREATE INDEX IF NOT EXISTS idx_rj_f69_tenant_updated
  ON public.rj_interview_cx_deescalation_sims_f69 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f69_tenant_status
  ON public.rj_interview_cx_deescalation_sims_f69 (tenant_id, status);

CREATE TABLE IF NOT EXISTS public.rj_interview_accommodations_r18_f70 (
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

CREATE INDEX IF NOT EXISTS idx_rj_f70_tenant_updated
  ON public.rj_interview_accommodations_r18_f70 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f70_tenant_status
  ON public.rj_interview_accommodations_r18_f70 (tenant_id, status);

ALTER TABLE public.rj_interview_keystroke_forensics_f66 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rj_interview_irt_adaptive_tests_f67 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rj_interview_regional_pinning_f68 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rj_interview_cx_deescalation_sims_f69 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rj_interview_accommodations_r18_f70 ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'rj_interview_keystroke_forensics_f66',
    'rj_interview_irt_adaptive_tests_f67',
    'rj_interview_regional_pinning_f68',
    'rj_interview_cx_deescalation_sims_f69',
    'rj_interview_accommodations_r18_f70'
  ] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', t || '_tenant_isolation', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL USING (tenant_id = current_setting(''app.tenant_id'', true)) WITH CHECK (tenant_id = current_setting(''app.tenant_id'', true));',
      t || '_tenant_isolation',
      t
    );
  END LOOP;
END $$;
