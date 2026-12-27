import crypto from "node:crypto";
import type {
  AuthLookupPort,
  WorkspaceRole,
} from "../../src/lib/server-auth-guard";
import type {
  CoreExecutionStatus,
  CoreStateRepository,
  CoreStateRow,
  UsageLedgerEntry,
} from "../../core/shared/production_kernel";

/**
 * Test-only repository fixture implementing CoreStateRepository with full
 * tenant isolation, idempotency deduplication, optimistic locking, and an
 * immutable usage ledger (deleteById never refunds consumed units).
 */
export function createMockCoreStateRepository<
  TPayload = Record<string, unknown>,
>(): CoreStateRepository<TPayload> {
  const rows = new Map<string, CoreStateRow<TPayload>>();
  const idempotencyIndex = new Map<string, string>();
  const ledger: UsageLedgerEntry[] = [];

  return {
    async findByIdempotencyKey(tenantId, idempotencyKey) {
      const id = idempotencyIndex.get(`${tenantId}:${idempotencyKey}`);
      if (!id) return null;
      return rows.get(id) ?? null;
    },

    async findById(tenantId, id) {
      const row = rows.get(id);
      if (!row || row.tenant_id !== tenantId) return null;
      return row;
    },

    async listByTenant(tenantId, limit = 50) {
      return Array.from(rows.values())
        .filter((r) => r.tenant_id === tenantId)
        .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
        .slice(0, limit);
    },

    async insert(input: {
      id: string;
      tenant_id: string;
      actor_id: string;
      idempotency_key: string;
      status: CoreExecutionStatus;
      payload_json: TPayload;
      audit_checksum: string;
    }) {
      const now = new Date().toISOString();
      const row: CoreStateRow<TPayload> = {
        id: input.id,
        tenant_id: input.tenant_id,
        actor_id: input.actor_id,
        idempotency_key: input.idempotency_key,
        status: input.status,
        version: 1,
        payload_json: input.payload_json,
        audit_checksum: input.audit_checksum,
        created_at: now,
        updated_at: now,
      };
      rows.set(row.id, row);
      idempotencyIndex.set(`${row.tenant_id}:${row.idempotency_key}`, row.id);
      return row;
    },

    async updateWithOptimisticLock(input) {
      const existing = rows.get(input.id);
      if (
        !existing ||
        existing.tenant_id !== input.tenantId ||
        existing.version !== input.expectedVersion
      ) {
        return null;
      }
      const updated: CoreStateRow<TPayload> = {
        ...existing,
        status: input.status,
        version: existing.version + 1,
        payload_json: input.payload_json,
        audit_checksum: input.audit_checksum,
        updated_at: new Date().toISOString(),
      };
      rows.set(updated.id, updated);
      return updated;
    },

    async deleteById(tenantId, id) {
      const existing = rows.get(id);
      if (!existing || existing.tenant_id !== tenantId) return false;
      rows.delete(id);
      idempotencyIndex.delete(`${tenantId}:${existing.idempotency_key}`);
      // Intentionally do NOT delete or decrement `ledger` (immutable usage ledger)
      return true;
    },

    async recordUsage(entry) {
      ledger.push({
        ...entry,
        id: crypto.randomUUID(),
        created_at: new Date().toISOString(),
      });
    },

    async getTotalConsumedUnits(tenantId, featureId) {
      return ledger
        .filter((e) => e.tenant_id === tenantId && e.feature_id === featureId)
        .reduce((sum, e) => sum + e.units_consumed, 0);
    },
  };
}

export interface MockPrincipalFixture {
  apiKey: string;
  userId: string;
  tenantId: string;
  role: WorkspaceRole;
  isActive?: boolean;
  expiresAt?: string | null;
}

export function createMockAuthLookup(
  fixtures: MockPrincipalFixture[],
): AuthLookupPort {
  const byKey = new Map<string, MockPrincipalFixture>();
  const byUser = new Map<string, MockPrincipalFixture>();
  for (const f of fixtures) {
    byKey.set(f.apiKey, f);
    byUser.set(f.userId, f);
  }

  return {
    async findApiKey(rawKey) {
      const hit = byKey.get(rawKey);
      if (!hit) return null;
      return {
        userId: hit.userId,
        isActive: hit.isActive ?? true,
        expiresAt: hit.expiresAt ?? null,
      };
    },
    async touchApiKeyLastUsed() {
      return undefined;
    },
    async findPrimaryMembership(userId) {
      const hit = byUser.get(userId);
      if (!hit) return null;
      return { workspaceId: hit.tenantId, role: hit.role };
    },
    async getSessionUser() {
      return null;
    },
    checkApiKeyRateLimit() {
      return null;
    },
  };
}

export function makeAuthRequest(
  path: string,
  options: {
    method?: string;
    apiKey?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {},
): Request {
  const headers: Record<string, string> = {
    ...(options.headers ?? {}),
  };
  if (options.apiKey) {
    headers.authorization = `Bearer ${options.apiKey}`;
  }
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
  }
  return new Request(`https://rj-interview.test${path}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
}

export function measureP95Ms(samples: number[]): number {
  if (samples.length === 0) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return sorted[idx];
}
