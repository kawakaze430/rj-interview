import type {
  CoreExecutionStatus,
  CoreStateRepository,
  CoreStateRow,
  UsageLedgerEntry,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  FEATURE_ID,
  TABLE_NAME,
  type OnboardingTemplatePayload,
} from "./zero_friction_importer_interactive_templates_schema";

export interface InsertOnboardingTemplateRowInput {
  id: string;
  tenant_id: string;
  actor_id: string;
  idempotency_key: string;
  status: CoreExecutionStatus;
  payload_json: OnboardingTemplatePayload;
  audit_checksum: string;
}

export interface UpdateOnboardingTemplateRowInput {
  tenantId: string;
  id: string;
  expectedVersion: number;
  status: CoreExecutionStatus;
  payload_json: OnboardingTemplatePayload;
  audit_checksum: string;
}

export class OnboardingTemplateRepositoryAdapter {
  constructor(
    private readonly repository: CoreStateRepository<OnboardingTemplatePayload>,
  ) {}

  async findByIdempotencyKey(
    tenantId: string,
    idempotencyKey: string,
  ): Promise<CoreStateRow<OnboardingTemplatePayload> | null> {
    return this.repository.findByIdempotencyKey(tenantId, idempotencyKey);
  }

  async findById(
    tenantId: string,
    id: string,
  ): Promise<CoreStateRow<OnboardingTemplatePayload> | null> {
    return this.repository.findById(tenantId, id);
  }

  async listByTenant(
    tenantId: string,
    limit = 25,
  ): Promise<CoreStateRow<OnboardingTemplatePayload>[]> {
    return this.repository.listByTenant(tenantId, limit);
  }

  async insert(
    input: InsertOnboardingTemplateRowInput,
  ): Promise<CoreStateRow<OnboardingTemplatePayload>> {
    return this.repository.insert(input);
  }

  async updateWithOptimisticLock(
    input: UpdateOnboardingTemplateRowInput,
  ): Promise<CoreStateRow<OnboardingTemplatePayload> | null> {
    return this.repository.updateWithOptimisticLock(input);
  }

  async deleteById(tenantId: string, id: string): Promise<boolean> {
    return this.repository.deleteById(tenantId, id);
  }

  async recordUsage(
    entry: Omit<UsageLedgerEntry, "id" | "created_at">,
  ): Promise<void> {
    return this.repository.recordUsage(entry);
  }

  async getTotalConsumedUnits(tenantId: string): Promise<number> {
    return this.repository.getTotalConsumedUnits(tenantId, FEATURE_ID);
  }
}

/**
 * Creates a live Supabase-backed repository adapter for R04-F19.
 * Never instantiates in-memory Map/array fallback stores in production.
 */
export function createOnboardingTemplateAdapter(
  repository?: CoreStateRepository<OnboardingTemplatePayload>,
): OnboardingTemplateRepositoryAdapter {
  const backingRepository =
    repository ??
    createSupabaseStateRepository<OnboardingTemplatePayload>(TABLE_NAME);
  return new OnboardingTemplateRepositoryAdapter(backingRepository);
}
