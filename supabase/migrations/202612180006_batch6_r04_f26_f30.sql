-- Batch 6 (R04-F26..R04-F30) — Part of #1
-- Normalized PostgreSQL DDL with composite tenant indexes and RLS.

CREATE TABLE IF NOT EXISTS public.rj_interview_comms_delivery_log_f26 (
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

CREATE INDEX IF NOT EXISTS idx_rj_f26_tenant_updated
  ON public.rj_interview_comms_delivery_log_f26 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f26_tenant_status
  ON public.rj_interview_comms_delivery_log_f26 (tenant_id, status);

CREATE TABLE IF NOT EXISTS public.rj_interview_enterprise_scim_sync_f27 (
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

CREATE INDEX IF NOT EXISTS idx_rj_f27_tenant_updated
  ON public.rj_interview_enterprise_scim_sync_f27 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f27_tenant_status
  ON public.rj_interview_enterprise_scim_sync_f27 (tenant_id, status);

CREATE TABLE IF NOT EXISTS public.rj_interview_graph_sync_entities_f28 (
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

CREATE INDEX IF NOT EXISTS idx_rj_f28_tenant_updated
  ON public.rj_interview_graph_sync_entities_f28 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f28_tenant_status
  ON public.rj_interview_graph_sync_entities_f28 (tenant_id, status);

CREATE TABLE IF NOT EXISTS public.rj_interview_audio_media_sessions_f29 (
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

CREATE INDEX IF NOT EXISTS idx_rj_f29_tenant_updated
  ON public.rj_interview_audio_media_sessions_f29 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f29_tenant_status
  ON public.rj_interview_audio_media_sessions_f29 (tenant_id, status);

CREATE TABLE IF NOT EXISTS public.rj_interview_ocr_extraction_jobs_f30 (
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

CREATE INDEX IF NOT EXISTS idx_rj_f30_tenant_updated
  ON public.rj_interview_ocr_extraction_jobs_f30 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rj_f30_tenant_status
  ON public.rj_interview_ocr_extraction_jobs_f30 (tenant_id, status);

ALTER TABLE public.rj_interview_comms_delivery_log_f26 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rj_interview_enterprise_scim_sync_f27 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rj_interview_graph_sync_entities_f28 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rj_interview_audio_media_sessions_f29 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rj_interview_ocr_extraction_jobs_f30 ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'rj_interview_comms_delivery_log_f26',
    'rj_interview_enterprise_scim_sync_f27',
    'rj_interview_graph_sync_entities_f28',
    'rj_interview_audio_media_sessions_f29',
    'rj_interview_ocr_extraction_jobs_f30'
  ] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', t || '_tenant_isolation', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL USING (tenant_id = current_setting(''app.tenant_id'', true)) WITH CHECK (tenant_id = current_setting(''app.tenant_id'', true));',
      t || '_tenant_isolation',
      t
    );
  END LOOP;
END $$;
