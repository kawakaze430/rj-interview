import crypto from "node:crypto";
import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import type {
  CreateRebacCheckInput,
  OutboxEntry,
  RebacCheckPayload,
  UpdateRebacCheckInput,
} from "./r22_authzed_rebac_tenant_isolation_schema";

export function createRebacSupabaseRepository(): CoreStateRepository<RebacCheckPayload> {
  return createSupabaseStateRepository<RebacCheckPayload>(
    "rj_interview_reliability_incidents_f09",
  );
}

const RELATION_PERMISSION_MATRIX: Record<string, readonly string[]> = {
  owner: ["read", "write", "delete", "admin", "share"],
  admin: ["read", "write", "delete", "admin", "share"],
  editor: ["read", "write", "share"],
  interviewer: ["read", "write"],
  viewer: ["read"],
  candidate: ["read"],
};

export function evaluateRebacDecision(
  tenantId: string,
  input: CreateRebacCheckInput,
  degradedMode: boolean,
  fallbackReason?: string,
): RebacCheckPayload {
  const granted = RELATION_PERMISSION_MATRIX[input.tuple.relation] ?? [];
  // Fail-closed on write/delete/admin when degraded in fully_consistent mode
  const isMutating =
    input.permission === "write" ||
    input.permission === "delete" ||
    input.permission === "admin" ||
    input.permission === "share";

  let allowed = granted.includes(input.permission);
  let decisionReason = allowed
    ? `Granted by OWN-19 relation '${input.tuple.relation}' on '${input.tuple.resourceType}:${input.tuple.resourceId}'.`
    : `Denied: relation '${input.tuple.relation}' does not grant '${input.permission}'.`;

  if (degradedMode && isMutating) {
    allowed = false;
    decisionReason =
      "Fail-closed: mutating ReBAC permission denied while R22 circuit breaker/degraded mode is active.";
  }

  const zedToken =
    input.zedToken ??
    computeSha256Hex({
      tenantId,
      tuple: input.tuple,
      consistencyMode: input.consistencyMode,
      ts: Math.floor(Date.now() / 1000),
    }).slice(0, 32);

  const outboxEntry: OutboxEntry = {
    outboxId: crypto.randomUUID(),
    eventType: "com.vitatalent.r04.r22_authzed_rebac_tenant_isolation.v1",
    status: input.simulateOutboxFailure || degradedMode ? "PENDING" : "DELIVERED",
    attempts: 1,
    checksum: computeSha256Hex({ tenantId, tuple: input.tuple, zedToken, allowed }),
    updatedAt: new Date().toISOString(),
  };

  return {
    tuple: input.tuple,
    permission: input.permission,
    allowed,
    decisionReason,
    zedToken,
    consistencyMode: input.consistencyMode,
    outbox: [outboxEntry],
    degradedMode,
    ...(fallbackReason ? { fallbackReason } : {}),
  };
}

export function updateRebacPayload(
  existing: RebacCheckPayload,
  input: UpdateRebacCheckInput,
  degradedMode: boolean,
  fallbackReason?: string,
): RebacCheckPayload {
  const updatedOutbox: OutboxEntry[] = input.replayOutbox
    ? existing.outbox.map((entry) =>
        entry.status === "PENDING"
          ? {
              ...entry,
              status: degradedMode ? "PENDING" : "REPLAYED",
              attempts: entry.attempts + 1,
              updatedAt: new Date().toISOString(),
            }
          : entry,
      )
    : existing.outbox;

  return {
    ...existing,
    outbox: updatedOutbox,
    ...(input.incidentResolutionNote !== undefined
      ? { incidentResolutionNote: input.incidentResolutionNote }
      : {}),
    degradedMode,
    ...(fallbackReason ? { fallbackReason } : {}),
  };
}
