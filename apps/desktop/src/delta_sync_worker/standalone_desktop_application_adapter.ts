import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../../../core/shared/supabase_state_repository";
import {
  DESKTOP_COLD_LAUNCH_SLA_MS,
  DESKTOP_IDLE_RAM_SLA_MB,
  DESKTOP_IPC_CHANNEL,
  DESKTOP_TABLE_NAME,
  type CreateStandaloneDesktopSyncParsed,
  type PendingOp,
  type StandaloneDesktopSyncPayload,
} from "./standalone_desktop_application_schema";

export function createStandaloneDesktopSyncSupabaseRepository(): CoreStateRepository<StandaloneDesktopSyncPayload> {
  return createSupabaseStateRepository<StandaloneDesktopSyncPayload>(
    DESKTOP_TABLE_NAME,
  );
}

export function isWithinDesktopSla(
  coldLaunchMs: number,
  idleRamMb: number,
): boolean {
  return (
    coldLaunchMs < DESKTOP_COLD_LAUNCH_SLA_MS &&
    idleRamMb < DESKTOP_IDLE_RAM_SLA_MB
  );
}

export function deduplicatePendingOps(pendingOps: PendingOp[]): {
  dedupedOps: PendingOp[];
  deduplicatedOpsCount: number;
  conflictDiffsCount: number;
} {
  const seenOpIds = new Set<string>();
  const dedupedOps: PendingOp[] = [];
  let conflictDiffsCount = 0;
  let maxLocalClock = Number.NEGATIVE_INFINITY;

  for (const op of pendingOps) {
    if (seenOpIds.has(op.opId)) {
      continue;
    }
    seenOpIds.add(op.opId);
    if (op.localClock < maxLocalClock) {
      conflictDiffsCount += 1;
    } else {
      maxLocalClock = op.localClock;
    }
    dedupedOps.push(op);
  }

  return {
    dedupedOps,
    deduplicatedOpsCount: pendingOps.length - dedupedOps.length,
    conflictDiffsCount,
  };
}

export function buildStandaloneDesktopSyncPayload(
  input: CreateStandaloneDesktopSyncParsed,
  tenantId: string,
  degradedMode: boolean,
): StandaloneDesktopSyncPayload {
  const { dedupedOps, deduplicatedOpsCount, conflictDiffsCount } =
    deduplicatePendingOps(input.pendingOps);
  const appliedOpsCount = dedupedOps.length;
  const nextSeq = input.lastSeq + appliedOpsCount;
  const withinDesktopSla = isWithinDesktopSla(
    input.coldLaunchMs,
    input.idleRamMb,
  );

  const syncManifestDigestSha256 = computeSha256Hex({
    tenantId,
    deviceId: input.deviceId,
    osPlatform: input.osPlatform,
    appVersion: input.appVersion,
    lastSeq: input.lastSeq,
    nextSeq,
    airGappedKioskMode: input.airGappedKioskMode,
    sqlCipherEncrypted: input.sqlCipherEncrypted,
    pendingOps: dedupedOps,
  });

  return {
    deviceId: input.deviceId,
    osPlatform: input.osPlatform,
    appVersion: input.appVersion,
    lastSeq: input.lastSeq,
    nextSeq,
    appliedOpsCount,
    deduplicatedOpsCount,
    conflictDiffsCount,
    pendingOps: dedupedOps,
    airGappedKioskMode: input.airGappedKioskMode,
    sqlCipherEncrypted: input.sqlCipherEncrypted,
    coldLaunchMs: input.coldLaunchMs,
    idleRamMb: input.idleRamMb,
    withinDesktopSla,
    ipcChannel: DESKTOP_IPC_CHANNEL,
    syncMode: degradedMode
      ? "LOCAL_SQLCIPHER_AIRGAP_HOLD"
      : "DELTA_SYNC_ACTIVE",
    syncManifestDigestSha256,
    degradedMode,
    reviewerNotes: null,
  };
}
