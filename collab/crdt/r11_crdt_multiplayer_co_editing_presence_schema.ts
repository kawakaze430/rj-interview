import { z } from "zod";
import type { CoreStateTableName } from "../../core/shared/supabase_state_repository";

export const R04_F22_FEATURE_ID = "R04-F22" as const;
export const R04_F22_EVENT_TYPE =
  "com.vitatalent.r04.r11_crdt_multiplayer_co_editing_presence.v1" as const;
export const R04_F22_EVENT_SOURCE =
  "/api/v2/rj_interview/r11-crdt-multiplayer-co-editing-presence" as const;
export const R04_F22_TABLE_NAME: CoreStateTableName =
  "rj_interview_collab_crdt_snapshots_f22";

export const MAX_CONCURRENT_EDITORS = 25;
export const PROPAGATION_SLA_MS = 40;

const IsoTimestampSchema = z
  .string()
  .min(1)
  .max(64)
  .refine((value) => !Number.isNaN(Date.parse(value)), {
    message: "Invalid ISO-8601 timestamp.",
  });

export const CrdtVectorClockSchema = z.record(
  z.string().min(1).max(128),
  z.number().int().nonnegative(),
);

export const CrdtCursorPositionSchema = z.object({
  anchor: z.number().int().nonnegative(),
  head: z.number().int().nonnegative(),
  blockId: z.string().min(1).max(128).optional(),
});

export const PresenceEditorSchema = z.object({
  clientId: z.string().min(1).max(128),
  actorId: z.string().min(1).max(128),
  displayName: z.string().min(1).max(120),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, "Color must be a 6-digit hex code.")
    .default("#2563eb"),
  status: z.enum(["active", "idle", "away"]).default("active"),
  cursor: CrdtCursorPositionSchema.optional(),
  lastSeenAt: IsoTimestampSchema.optional(),
});

export const CrdtDeltaOperationSchema = z.object({
  opId: z.string().min(1).max(128),
  clientId: z.string().min(1).max(128),
  lamportClock: z.number().int().nonnegative(),
  path: z.string().min(1).max(256),
  kind: z.enum(["insert", "delete", "replace", "format", "awareness"]),
  value: z.string().max(16384).optional(),
});

export const CreateCrdtSnapshotInputSchema = z.object({
  documentId: z.string().min(1).max(128),
  roomId: z.string().min(1).max(128),
  stateVector: CrdtVectorClockSchema.default({}),
  incomingStateVector: CrdtVectorClockSchema.optional(),
  operations: z.array(CrdtDeltaOperationSchema).max(500).default([]),
  editors: z
    .array(PresenceEditorSchema)
    .max(MAX_CONCURRENT_EDITORS)
    .default([]),
  snapshotBase64: z.string().max(262144).optional(),
  simulateDegraded: z.boolean().optional().default(false),
});

export const PatchCrdtSnapshotInputSchema = z.object({
  id: z.string().min(1).max(128),
  expectedVersion: z.number().int().positive(),
  incomingStateVector: CrdtVectorClockSchema.optional(),
  operations: z.array(CrdtDeltaOperationSchema).max(500).optional(),
  editors: z
    .array(PresenceEditorSchema)
    .max(MAX_CONCURRENT_EDITORS)
    .optional(),
  removeClientIds: z
    .array(z.string().min(1).max(128))
    .max(MAX_CONCURRENT_EDITORS)
    .optional(),
  snapshotBase64: z.string().max(262144).optional(),
  simulateDegraded: z.boolean().optional().default(false),
});

export const GetCrdtSnapshotQuerySchema = z.object({
  id: z.string().min(1).max(128).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional().default(25),
});

export const DeleteCrdtSnapshotQuerySchema = z.object({
  id: z.string().min(1).max(128),
});

export type CrdtVectorClock = z.infer<typeof CrdtVectorClockSchema>;
export type CrdtCursorPosition = z.infer<typeof CrdtCursorPositionSchema>;
export type PresenceEditor = z.infer<typeof PresenceEditorSchema>;
export type CrdtDeltaOperation = z.infer<typeof CrdtDeltaOperationSchema>;
export type CreateCrdtSnapshotInput = z.infer<
  typeof CreateCrdtSnapshotInputSchema
>;
export type PatchCrdtSnapshotInput = z.infer<
  typeof PatchCrdtSnapshotInputSchema
>;
export type GetCrdtSnapshotQuery = z.infer<typeof GetCrdtSnapshotQuerySchema>;
export type DeleteCrdtSnapshotQuery = z.infer<
  typeof DeleteCrdtSnapshotQuerySchema
>;

export interface CrdtSnapshotPayload {
  featureId: typeof R04_F22_FEATURE_ID;
  documentId: string;
  roomId: string;
  stateVector: CrdtVectorClock;
  lamportClock: number;
  operations: CrdtDeltaOperation[];
  appliedOperationCount: number;
  presenceRoster: PresenceEditor[];
  activeEditorCount: number;
  maxConcurrentEditors: number;
  snapshotBase64: string;
  deltaDigestSha256: string;
  propagationMs: number;
  withinPropagationSla: boolean;
  degradedFallback: boolean;
  degradedReason: string | null;
  mergedAt: string;
}
