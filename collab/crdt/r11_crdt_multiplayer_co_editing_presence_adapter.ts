import type {
  CoreExecutionStatus,
  CoreStateRepository,
  CoreStateRow,
  UsageLedgerEntry,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  R04_F22_FEATURE_ID,
  R04_F22_TABLE_NAME,
  type CrdtSnapshotPayload,
} from "./r11_crdt_multiplayer_co_editing_presence_schema";

export interface InsertCrdtSnapshotRecord {
  id: string;
  tenant_id: string;
  actor_id: string;
  idempotency_key: string;
  status: CoreExecutionStatus;
  payload_json: CrdtSnapshotPayload;
  audit_checksum: string;
}

export interface UpdateCrdtSnapshotRecord {
  tenantId: string;
  id: string;
  expectedVersion: number;
  status: CoreExecutionStatus;
  payload_json: CrdtSnapshotPayload;
  audit_checksum: string;
}

export function createCrdtPresenceRepository(): CoreStateRepository<CrdtSnapshotPayload> {
  return createSupabaseStateRepository<CrdtSnapshotPayload>(R04_F22_TABLE_NAME);
}

/**
 * Persistence adapter backed exclusively by CoreStateRepository (Supabase in production).
 */
export class CrdtPresencePersistenceAdapter {
  private readonly repository: CoreStateRepository<CrdtSnapshotPayload>;

  constructor(repository?: CoreStateRepository<CrdtSnapshotPayload>) {
    this.repository = repository ?? createCrdtPresenceRepository();
  }

  async findByIdempotencyKey(
    tenantId: string,
    idempotencyKey: string,
  ): Promise<CoreStateRow<CrdtSnapshotPayload> | null> {
    return this.repository.findByIdempotencyKey(tenantId, idempotencyKey);
  }

  async findById(
    tenantId: string,
    id: string,
  ): Promise<CoreStateRow<CrdtSnapshotPayload> | null> {
    return this.repository.findById(tenantId, id);
  }

  async listByTenant(
    tenantId: string,
    limit = 25,
  ): Promise<CoreStateRow<CrdtSnapshotPayload>[]> {
    return this.repository.listByTenant(tenantId, limit);
  }

  async insertSnapshot(
    input: InsertCrdtSnapshotRecord,
  ): Promise<CoreStateRow<CrdtSnapshotPayload>> {
    return this.repository.insert(input);
  }

  async updateSnapshotWithOptimisticLock(
    input: UpdateCrdtSnapshotRecord,
  ): Promise<CoreStateRow<CrdtSnapshotPayload> | null> {
    return this.repository.updateWithOptimisticLock(input);
  }

  async deleteSnapshot(tenantId: string, id: string): Promise<boolean> {
    return this.repository.deleteById(tenantId, id);
  }

  async recordUsage(
    entry: Omit<UsageLedgerEntry, "id" | "created_at">,
  ): Promise<void> {
    return this.repository.recordUsage(entry);
  }

  async getTotalConsumedUnits(tenantId: string): Promise<number> {
    return this.repository.getTotalConsumedUnits(tenantId, R04_F22_FEATURE_ID);
  }
}

export function createCrdtPresenceAdapter(
  repository?: CoreStateRepository<CrdtSnapshotPayload>,
): CrdtPresencePersistenceAdapter {
  return new CrdtPresencePersistenceAdapter(repository);
}
