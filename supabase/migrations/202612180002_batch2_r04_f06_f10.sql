-- Batch 2 (R04-F06 through R04-F10) Normalized Production Schema
-- Part of #1 (R04-F06, R04-F07, R04-F08, R04-F09, R04-F10)
-- Idempotent DDL with tenant-scoped composite indexes, ON DELETE CASCADE,
-- optimistic locking version counters, and Row-Level Security.

CREATE TABLE IF NOT EXISTS rj_interview_core_f06_state_f06 (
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

CREATE INDEX IF NOT EXISTS idx_r04_f06_tenant_updated
  ON rj_interview_core_f06_state_f06 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_r04_f06_tenant_status
  ON rj_interview_core_f06_state_f06 (tenant_id, status);

CREATE TABLE IF NOT EXISTS rj_interview_core_f07_state_f07 (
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

CREATE INDEX IF NOT EXISTS idx_r04_f07_tenant_updated
  ON rj_interview_core_f07_state_f07 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_r04_f07_tenant_status
  ON rj_interview_core_f07_state_f07 (tenant_id, status);

CREATE TABLE IF NOT EXISTS rj_interview_core_f08_state_f08 (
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

CREATE INDEX IF NOT EXISTS idx_r04_f08_tenant_updated
  ON rj_interview_core_f08_state_f08 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_r04_f08_tenant_status
  ON rj_interview_core_f08_state_f08 (tenant_id, status);

CREATE TABLE IF NOT EXISTS rj_interview_reliability_incidents_f09 (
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

CREATE INDEX IF NOT EXISTS idx_r04_f09_tenant_updated
  ON rj_interview_reliability_incidents_f09 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_r04_f09_tenant_status
  ON rj_interview_reliability_incidents_f09 (tenant_id, status);

CREATE TABLE IF NOT EXISTS rj_interview_ai_routing_traces_f10 (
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

CREATE INDEX IF NOT EXISTS idx_r04_f10_tenant_updated
  ON rj_interview_ai_routing_traces_f10 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_r04_f10_tenant_status
  ON rj_interview_ai_routing_traces_f10 (tenant_id, status);

-- Enable Row-Level Security on all Batch 2 tables
ALTER TABLE rj_interview_core_f06_state_f06 ENABLE ROW LEVEL SECURITY;
ALTER TABLE rj_interview_core_f07_state_f07 ENABLE ROW LEVEL SECURITY;
ALTER TABLE rj_interview_core_f08_state_f08 ENABLE ROW LEVEL SECURITY;
ALTER TABLE rj_interview_reliability_incidents_f09 ENABLE ROW LEVEL SECURITY;
ALTER TABLE rj_interview_ai_routing_traces_f10 ENABLE ROW LEVEL SECURITY;

-- Tenant-scoped RLS policies for authenticated workspace members
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'rj_interview_core_f06_state_f06',
    'rj_interview_core_f07_state_f07',
    'rj_interview_core_f08_state_f08',
    'rj_interview_reliability_incidents_f09',
    'rj_interview_ai_routing_traces_f10'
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
