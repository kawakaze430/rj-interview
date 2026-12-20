-- Batch 1 (R04-F01 through R04-F05) Normalized Production Schema
-- Part of #1 (R04-F01, R04-F02, R04-F03, R04-F04, R04-F05)
-- Idempotent DDL with tenant-scoped composite indexes, ON DELETE CASCADE,
-- optimistic locking version counters, immutable usage ledger, and RLS.

CREATE TABLE IF NOT EXISTS rj_interview_core_f01_state_f01 (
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

CREATE INDEX IF NOT EXISTS idx_r04_f01_tenant_updated
  ON rj_interview_core_f01_state_f01 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_r04_f01_tenant_status
  ON rj_interview_core_f01_state_f01 (tenant_id, status);

CREATE TABLE IF NOT EXISTS rj_interview_core_f02_state_f02 (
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

CREATE INDEX IF NOT EXISTS idx_r04_f02_tenant_updated
  ON rj_interview_core_f02_state_f02 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_r04_f02_tenant_status
  ON rj_interview_core_f02_state_f02 (tenant_id, status);

CREATE TABLE IF NOT EXISTS rj_interview_core_f03_state_f03 (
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

CREATE INDEX IF NOT EXISTS idx_r04_f03_tenant_updated
  ON rj_interview_core_f03_state_f03 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_r04_f03_tenant_status
  ON rj_interview_core_f03_state_f03 (tenant_id, status);

CREATE TABLE IF NOT EXISTS rj_interview_core_f04_state_f04 (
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

CREATE INDEX IF NOT EXISTS idx_r04_f04_tenant_updated
  ON rj_interview_core_f04_state_f04 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_r04_f04_tenant_status
  ON rj_interview_core_f04_state_f04 (tenant_id, status);

CREATE TABLE IF NOT EXISTS rj_interview_core_f05_state_f05 (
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

CREATE INDEX IF NOT EXISTS idx_r04_f05_tenant_updated
  ON rj_interview_core_f05_state_f05 (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_r04_f05_tenant_status
  ON rj_interview_core_f05_state_f05 (tenant_id, status);

-- Immutable quota & execution usage ledger (DELETE on feature rows never refunds consumed budget)
CREATE TABLE IF NOT EXISTS rj_interview_core_usage_ledger (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  actor_id        uuid NOT NULL,
  feature_id      text NOT NULL,
  resource_id     uuid NOT NULL,
  units_consumed  integer NOT NULL CHECK (units_consumed > 0),
  event_type      text NOT NULL,
  audit_checksum  text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_r04_usage_ledger_tenant_feature
  ON rj_interview_core_usage_ledger (tenant_id, feature_id, created_at DESC);

-- Enable Row-Level Security on all Batch 1 tables
ALTER TABLE rj_interview_core_f01_state_f01 ENABLE ROW LEVEL SECURITY;
ALTER TABLE rj_interview_core_f02_state_f02 ENABLE ROW LEVEL SECURITY;
ALTER TABLE rj_interview_core_f03_state_f03 ENABLE ROW LEVEL SECURITY;
ALTER TABLE rj_interview_core_f04_state_f04 ENABLE ROW LEVEL SECURITY;
ALTER TABLE rj_interview_core_f05_state_f05 ENABLE ROW LEVEL SECURITY;
ALTER TABLE rj_interview_core_usage_ledger ENABLE ROW LEVEL SECURITY;

-- Tenant-scoped RLS policies for authenticated workspace members
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'rj_interview_core_f01_state_f01',
    'rj_interview_core_f02_state_f02',
    'rj_interview_core_f03_state_f03',
    'rj_interview_core_f04_state_f04',
    'rj_interview_core_f05_state_f05'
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

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'rj_interview_core_usage_ledger' AND policyname = 'rj_interview_core_usage_ledger_tenant_read'
  ) THEN
    CREATE POLICY rj_interview_core_usage_ledger_tenant_read
      ON rj_interview_core_usage_ledger
      FOR SELECT
      USING (EXISTS (SELECT 1 FROM organization_members m WHERE m."workspaceId" = rj_interview_core_usage_ledger.tenant_id AND m."userId" = auth.uid()));
  END IF;
END $$;
