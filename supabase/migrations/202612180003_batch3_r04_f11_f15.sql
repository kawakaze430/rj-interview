-- Batch 3 (R04-F11 through R04-F15) Normalized Production Schema
-- Part of #1 (R04-F11, R04-F12, R04-F13, R04-F14, R04-F15)
-- Idempotent DDL with tenant-scoped composite indexes, ON DELETE CASCADE,
-- optimistic locking version counters, and Row-Level Security.

CREATE TABLE IF NOT EXISTS rj_interview_telemetry_slo_windows_f11 (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  actor_id        uuid NOT NULL,
  idempotency_key text NOT NULL,
  status          text NOT NULL CHECK (status IN ('PENDING', 'RUNNING', 'COMPLETED', 'DEGRADED', 'FAILED')),
  version         integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  payload_json    jsonb NOT NULL DEFAULT '{}'::jsonb,
  audit_checksum  text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_r04_f11_tenant_updated
  ON rj_interview_telemetry_slo_windows_f11 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_r04_f11_tenant_status
  ON rj_interview_telemetry_slo_windows_f11 (tenant_id, status);

CREATE TABLE IF NOT EXISTS rj_interview_mcp_tool_invocations_f12 (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  actor_id        uuid NOT NULL,
  idempotency_key text NOT NULL,
  status          text NOT NULL CHECK (status IN ('PENDING', 'RUNNING', 'COMPLETED', 'DEGRADED', 'FAILED')),
  version         integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  payload_json    jsonb NOT NULL DEFAULT '{}'::jsonb,
  audit_checksum  text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_r04_f12_tenant_updated
  ON rj_interview_mcp_tool_invocations_f12 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_r04_f12_tenant_status
  ON rj_interview_mcp_tool_invocations_f12 (tenant_id, status);

CREATE TABLE IF NOT EXISTS rj_interview_cloudevents_outbox_f13 (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  actor_id        uuid NOT NULL,
  idempotency_key text NOT NULL,
  status          text NOT NULL CHECK (status IN ('PENDING', 'RUNNING', 'COMPLETED', 'DEGRADED', 'FAILED')),
  version         integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  payload_json    jsonb NOT NULL DEFAULT '{}'::jsonb,
  audit_checksum  text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_r04_f13_tenant_updated
  ON rj_interview_cloudevents_outbox_f13 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_r04_f13_tenant_status
  ON rj_interview_cloudevents_outbox_f13 (tenant_id, status);

CREATE TABLE IF NOT EXISTS rj_interview_search_sync_checkpoints_f14 (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  actor_id        uuid NOT NULL,
  idempotency_key text NOT NULL,
  status          text NOT NULL CHECK (status IN ('PENDING', 'RUNNING', 'COMPLETED', 'DEGRADED', 'FAILED')),
  version         integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  payload_json    jsonb NOT NULL DEFAULT '{}'::jsonb,
  audit_checksum  text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_r04_f14_tenant_updated
  ON rj_interview_search_sync_checkpoints_f14 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_r04_f14_tenant_status
  ON rj_interview_search_sync_checkpoints_f14 (tenant_id, status);

CREATE TABLE IF NOT EXISTS rj_interview_ci_quality_snapshots_f15 (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  actor_id        uuid NOT NULL,
  idempotency_key text NOT NULL,
  status          text NOT NULL CHECK (status IN ('PENDING', 'RUNNING', 'COMPLETED', 'DEGRADED', 'FAILED')),
  version         integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  payload_json    jsonb NOT NULL DEFAULT '{}'::jsonb,
  audit_checksum  text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_r04_f15_tenant_updated
  ON rj_interview_ci_quality_snapshots_f15 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_r04_f15_tenant_status
  ON rj_interview_ci_quality_snapshots_f15 (tenant_id, status);

ALTER TABLE rj_interview_telemetry_slo_windows_f11 ENABLE ROW LEVEL SECURITY;
ALTER TABLE rj_interview_mcp_tool_invocations_f12 ENABLE ROW LEVEL SECURITY;
ALTER TABLE rj_interview_cloudevents_outbox_f13 ENABLE ROW LEVEL SECURITY;
ALTER TABLE rj_interview_search_sync_checkpoints_f14 ENABLE ROW LEVEL SECURITY;
ALTER TABLE rj_interview_ci_quality_snapshots_f15 ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'rj_interview_telemetry_slo_windows_f11',
    'rj_interview_mcp_tool_invocations_f12',
    'rj_interview_cloudevents_outbox_f13',
    'rj_interview_search_sync_checkpoints_f14',
    'rj_interview_ci_quality_snapshots_f15'
  ]
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = tbl AND policyname = tbl || '_tenant_isolation'
    ) THEN
      EXECUTE format(
        'CREATE POLICY %I ON %I FOR ALL USING (EXISTS (SELECT 1 FROM organization_members m WHERE m."workspaceId" = %I.tenant_id AND m."userId" = auth.uid()))',
        tbl || '_tenant_isolation',
        tbl,
        tbl
      );
    END IF;
  END LOOP;
END $$;
