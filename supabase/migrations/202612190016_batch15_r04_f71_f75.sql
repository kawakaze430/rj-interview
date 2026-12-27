-- Batch 15 (R04-F71..R04-F75) — Part of #2
-- Normalized tenant-isolated state tables with RLS, RUNNING status CHECK, composite tenant indexes, and GIN payload_json indexes.

CREATE OR REPLACE FUNCTION public.rj_touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'rj_interview_blind_score_lock_f71',
    'rj_interview_api_design_studio_f72',
    'rj_interview_zero_training_vault_f73',
    'rj_interview_pstn_whatsapp_screening_f74',
    'rj_interview_candidate_nps_diagnostics_f75'
  ] LOOP
    EXECUTE format($tbl$
      CREATE TABLE IF NOT EXISTS public.%I (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        feature_id TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('PENDING', 'RUNNING', 'COMPLETED', 'DEGRADED', 'FAILED')),
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        audit_checksum TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT %I UNIQUE (tenant_id, idempotency_key)
      );
    $tbl$, t, t || '_tenant_idem_uniq');

    EXECUTE format(
      'CREATE INDEX IF NOT EXISTS %I ON public.%I (tenant_id, updated_at DESC);',
      'idx_' || t || '_tenant_updated',
      t
    );
    EXECUTE format(
      'CREATE INDEX IF NOT EXISTS %I ON public.%I (tenant_id, status);',
      'idx_' || t || '_tenant_status',
      t
    );
    EXECUTE format(
      'CREATE INDEX IF NOT EXISTS %I ON public.%I USING GIN (payload_json jsonb_path_ops);',
      'idx_' || t || '_payload_gin',
      t
    );

    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON public.%I;', t);
    EXECUTE format($pol$
      CREATE POLICY tenant_isolation_policy ON public.%I
      USING (tenant_id = current_setting('app.tenant_id', true))
      WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
    $pol$, t);

    EXECUTE format('DROP TRIGGER IF EXISTS trg_touch_updated_at ON public.%I;', t);
    EXECUTE format(
      'CREATE TRIGGER trg_touch_updated_at BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.rj_touch_updated_at();',
      t
    );
  END LOOP;
END $$;
