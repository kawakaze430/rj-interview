import crypto from "node:crypto";
import type { CoreStateRepository } from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  LIGHTHOUSE_PWA_SLA_MIN_SCORE,
  OFFLINE_PWA_TABLE_NAME,
  type CreateOfflinePwaSyncParsed,
  type OfflinePwaSyncPayload,
  type PushDeliveryState,
} from "./offline_first_responsive_pwa_push_alerts_schema";

export function createOfflinePwaSupabaseRepository(): CoreStateRepository<OfflinePwaSyncPayload> {
  return createSupabaseStateRepository<OfflinePwaSyncPayload>(OFFLINE_PWA_TABLE_NAME);
}

export function hashPushEndpoint(pushEndpoint: string): string {
  return crypto.createHash("sha256").update(pushEndpoint, "utf8").digest("hex");
}

export function buildOfflinePwaSyncPayload(
  input: CreateOfflinePwaSyncParsed,
  degradedMode: boolean,
): OfflinePwaSyncPayload {
  const seenMutationIds = new Set<string>();
  const appliedMutationIds: string[] = [];
  let deduplicatedCount = 0;
  let conflictsResolved = 0;
  let maxClientClockSeen = -1;

  for (const mutation of input.pendingMutations) {
    if (seenMutationIds.has(mutation.mutationId)) {
      deduplicatedCount += 1;
      continue;
    }
    seenMutationIds.add(mutation.mutationId);
    if (mutation.clientClock < maxClientClockSeen) {
      conflictsResolved += 1;
    } else {
      maxClientClockSeen = mutation.clientClock;
    }
    appliedMutationIds.push(mutation.mutationId);
  }

  const appliedCount = appliedMutationIds.length;
  const nextSyncSeq = input.lastSyncedSeq + appliedCount;
  const pushEndpointHashSha256 = input.pushEndpoint
    ? hashPushEndpoint(input.pushEndpoint)
    : null;
  const pushDeliveryState: PushDeliveryState = degradedMode
    ? "DEFERRED"
    : pushEndpointHashSha256
      ? "QUEUED"
      : "SKIPPED";

  return {
    deviceId: input.deviceId,
    storageEngine: input.storageEngine,
    lastSyncedSeq: input.lastSyncedSeq,
    nextSyncSeq,
    receivedCount: input.pendingMutations.length,
    appliedCount,
    deduplicatedCount,
    conflictsResolved,
    appliedMutationIds,
    pushEndpointHashSha256,
    pushDeliveryState,
    lighthousePwaScore: input.lighthousePwaScore,
    withinLighthouseSla: input.lighthousePwaScore >= LIGHTHOUSE_PWA_SLA_MIN_SCORE,
    syncMode: degradedMode ? "LOCAL_QUEUE_DEFERRED" : "RECONCILED",
    degradedMode,
  };
}
