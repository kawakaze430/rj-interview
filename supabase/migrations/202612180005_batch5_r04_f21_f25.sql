-- Batch 5 (R04-F21..R04-F25) — Part of #1
-- Normalized PostgreSQL DDL with composite tenant indexes and RLS.

CREATE TABLE IF NOT EXISTS public.rj_interview_perf_benchmark_runs_f21 (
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

CREATE INDEX IF NOT EXISTS idx_rj_f21_tenant_updated
  ON public.rj_interview_perf_benchmark_runs_f21 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f21_tenant_status
  ON public.rj_interview_perf_benchmark_runs_f21 (tenant_id, status);

CREATE TABLE IF NOT EXISTS public.rj_interview_collab_crdt_snapshots_f22 (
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

CREATE INDEX IF NOT EXISTS idx_rj_f22_tenant_updated
  ON public.rj_interview_collab_crdt_snapshots_f22 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f22_tenant_status
  ON public.rj_interview_collab_crdt_snapshots_f22 (tenant_id, status);

CREATE TABLE IF NOT EXISTS public.rj_interview_report_schedules_f23 (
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

CREATE INDEX IF NOT EXISTS idx_rj_f23_tenant_updated
  ON public.rj_interview_report_schedules_f23 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f23_tenant_status
  ON public.rj_interview_report_schedules_f23 (tenant_id, status);

CREATE TABLE IF NOT EXISTS public.rj_interview_document_export_jobs_f24 (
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

CREATE INDEX IF NOT EXISTS idx_rj_f24_tenant_updated
  ON public.rj_interview_document_export_jobs_f24 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f24_tenant_status
  ON public.rj_interview_document_export_jobs_f24 (tenant_id, status);

CREATE TABLE IF NOT EXISTS public.rj_interview_experiment_assignments_f25 (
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

CREATE INDEX IF NOT EXISTS idx_rj_f25_tenant_updated
  ON public.rj_interview_experiment_assignments_f25 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f25_tenant_status
  ON public.rj_interview_experiment_assignments_f25 (tenant_id, status);

ALTER TABLE public.rj_interview_perf_benchmark_runs_f21 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rj_interview_collab_crdt_snapshots_f22 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rj_interview_report_schedules_f23 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rj_interview_document_export_jobs_f24 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rj_interview_experiment_assignments_f25 ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'rj_interview_perf_benchmark_runs_f21',
    'rj_interview_collab_crdt_snapshots_f22',
    'rj_interview_report_schedules_f23',
    'rj_interview_document_export_jobs_f24',
    'rj_interview_experiment_assignments_f25'
  ] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', t || '_tenant_isolation', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL USING (tenant_id = current_setting(''app.tenant_id'', true)) WITH CHECK (tenant_id = current_setting(''app.tenant_id'', true));',
      t || '_tenant_isolation',
      t
    );
  END LOOP;
END $$;
