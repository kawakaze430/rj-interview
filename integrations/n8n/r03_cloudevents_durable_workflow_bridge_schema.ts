import { z } from "zod";
import type { CloudEventEnvelope } from "../../core/shared/production_kernel";

export const WORKFLOW_BRIDGE_FEATURE_ID = "R04-F13" as const;

export const WORKFLOW_BRIDGE_EVENT_TYPE =
  "com.vitatalent.r04.r03_cloudevents_durable_workflow_bridge.v1" as const;

export const WORKFLOW_BRIDGE_SOURCE =
  "/rj-interview/integrations/n8n/r03-cloudevents-durable-workflow-bridge" as const;

export const WORKFLOW_BRIDGE_TABLE =
  "rj_interview_cloudevents_outbox_f13" as const;

export const WorkflowBridgeActionSchema = z.enum([
  "POLL_DISPATCH",
  "RETRY",
  "DEAD_LETTER",
  "RESOLVE",
]);

export const WorkflowOutboxStateSchema = z.enum([
  "QUEUED",
  "DISPATCHING",
  "DELIVERED",
  "RETRY_SCHEDULED",
  "DEAD_LETTERED",
  "RESOLVED",
]);

export const CreateWorkflowBridgeSchema = z.object({
  workflowKey: z
    .string()
    .trim()
    .min(1, "workflowKey is required.")
    .max(160, "workflowKey must be at most 160 characters."),
  eventType: z
    .string()
    .trim()
    .min(3, "eventType must be at least 3 characters.")
    .max(200, "eventType must be at most 200 characters."),
  payload: z.record(z.string(), z.unknown()),
  destinationUrl: z
    .string()
    .trim()
    .url("destinationUrl must be a valid URL.")
    .refine((value) => value.startsWith("https://"), {
      message: "destinationUrl must use the https:// scheme.",
    })
    .optional(),
  maxAttempts: z.number().int().min(1).max(10).default(5),
  simulateDegraded: z.boolean().optional(),
});

export const UpdateWorkflowBridgeSchema = z.object({
  id: z.string().uuid("id must be a valid UUID."),
  expectedVersion: z
    .number()
    .int("expectedVersion must be an integer.")
    .positive("expectedVersion must be a positive integer."),
  action: WorkflowBridgeActionSchema.default("POLL_DISPATCH"),
  reviewerNotes: z
    .string()
    .trim()
    .min(1, "reviewerNotes cannot be empty when provided.")
    .max(1000, "reviewerNotes must be at most 1000 characters.")
    .optional(),
  simulateDegraded: z.boolean().optional(),
});

export const DeleteWorkflowBridgeSchema = z.object({
  id: z.string().uuid("id must be a valid UUID."),
});

export type WorkflowBridgeAction = z.output<typeof WorkflowBridgeActionSchema>;
export type WorkflowOutboxState = z.output<typeof WorkflowOutboxStateSchema>;

export type CreateWorkflowBridgeInput = z.output<
  typeof CreateWorkflowBridgeSchema
>;
export type CreateWorkflowBridgeRawInput = z.input<
  typeof CreateWorkflowBridgeSchema
>;

export type UpdateWorkflowBridgeInput = z.output<
  typeof UpdateWorkflowBridgeSchema
>;
export type UpdateWorkflowBridgeRawInput = z.input<
  typeof UpdateWorkflowBridgeSchema
>;

export type DeleteWorkflowBridgeInput = z.output<
  typeof DeleteWorkflowBridgeSchema
>;

export interface RetryBackoffEntry {
  attempt: number;
  delayMs: number;
  cumulativeDelayMs: number;
}

export interface WorkflowBridgeSignature {
  algorithm: "HMAC-SHA256";
  headerName: "x-rj-cloudevents-signature";
  signed: boolean;
  keyConfigured: boolean;
  digestHex: string | null;
}

export interface WorkflowBridgeDispatchAuditEntry {
  action: WorkflowBridgeAction;
  attempt: number;
  fromState: WorkflowOutboxState;
  toState: WorkflowOutboxState;
  degraded: boolean;
  timestamp: string;
  actorId: string;
  reviewerNotes: string | null;
}

export interface WorkflowBridgeOutboxPayload {
  featureId: typeof WORKFLOW_BRIDGE_FEATURE_ID;
  workflowKey: string;
  eventType: string;
  destinationUrl: string | null;
  outboxState: WorkflowOutboxState;
  attemptCount: number;
  maxAttempts: number;
  nextRetryAt: string | null;
  retryBackoffSchedule: RetryBackoffEntry[];
  enqueueLatencyMs: number;
  withinSloBudget: boolean;
  cloudEvent: CloudEventEnvelope<Record<string, unknown>>;
  signature: WorkflowBridgeSignature;
  degradedMode: boolean;
  lastError: string | null;
  reviewerNotes: string | null;
  dispatchHistory: WorkflowBridgeDispatchAuditEntry[];
  payloadDigestSha256: string;
}
