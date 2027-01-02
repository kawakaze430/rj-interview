import { z } from "zod";

export const RebacRelationTupleSchema = z.strictObject({
  resourceType: z.enum(["workspace", "session", "rubric", "scorecard", "portal"]),
  resourceId: z.string().trim().min(1).max(120),
  relation: z.enum(["owner", "admin", "editor", "viewer", "interviewer", "candidate"]),
  subjectType: z.enum(["user", "team", "service_account"]),
  subjectId: z.string().trim().min(1).max(120),
});

export const CreateRebacCheckSchema = z.strictObject({
  schemaVersion: z.literal(1).optional(),
  tuple: RebacRelationTupleSchema,
  permission: z.enum(["read", "write", "delete", "admin", "share"]),
  zedToken: z.string().trim().min(8).max(128).optional(),
  consistencyMode: z.enum(["fully_consistent", "minimize_latency"]).default("fully_consistent"),
  simulateOutboxFailure: z.boolean().optional().default(false),
  simulateDegraded: z.boolean().optional().default(false),
});

export const UpdateRebacCheckSchema = z.strictObject({
  schemaVersion: z.literal(1).optional(),
  id: z.string().uuid(),
  expectedVersion: z.number().int().min(1),
  replayOutbox: z.boolean().optional().default(false),
  incidentResolutionNote: z.string().trim().max(1000).optional(),
  simulateDegraded: z.boolean().optional().default(false),
});

export const DeleteRebacCheckSchema = z.strictObject({
  id: z.string().uuid(),
});

export type RebacRelationTuple = z.infer<typeof RebacRelationTupleSchema>;
export type CreateRebacCheckInput = z.infer<typeof CreateRebacCheckSchema>;
export type UpdateRebacCheckInput = z.infer<typeof UpdateRebacCheckSchema>;

export interface OutboxEntry {
  outboxId: string;
  eventType: string;
  status: "PENDING" | "REPLAYED" | "DELIVERED";
  attempts: number;
  checksum: string;
  updatedAt: string;
}

export interface RebacCheckPayload {
  tuple: RebacRelationTuple;
  permission: "read" | "write" | "delete" | "admin" | "share";
  allowed: boolean;
  decisionReason: string;
  zedToken: string;
  consistencyMode: "fully_consistent" | "minimize_latency";
  outbox: OutboxEntry[];
  incidentResolutionNote?: string;
  degradedMode: boolean;
  fallbackReason?: string;
}
