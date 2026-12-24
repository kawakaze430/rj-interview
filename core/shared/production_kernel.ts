import crypto from "node:crypto";
import { createPostgresTenantCircuitBreaker } from "./postgres_tenant_circuit_breaker";
import { createPostgresTenantRateLimiter } from "./postgres_tenant_rate_limiter";

export type CoreExecutionStatus =
  | "PENDING"
  | "RUNNING"
  | "COMPLETED"
  | "DEGRADED"
  | "FAILED";

export interface CoreStateRow<TPayload = Record<string, unknown>> {
  id: string;
  tenant_id: string;
  actor_id: string;
  idempotency_key: string;
  status: CoreExecutionStatus;
  version: number;
  payload_json: TPayload;
  audit_checksum: string;
  created_at: string;
  updated_at: string;
}

export interface UsageLedgerEntry {
  id: string;
  tenant_id: string;
  actor_id: string;
  feature_id: string;
  resource_id: string;
  units_consumed: number;
  event_type: string;
  audit_checksum: string;
  created_at: string;
}

export interface CoreStateRepository<TPayload = Record<string, unknown>> {
  findByIdempotencyKey(
    tenantId: string,
    idempotencyKey: string,
  ): Promise<CoreStateRow<TPayload> | null>;
  findById(
    tenantId: string,
    id: string,
  ): Promise<CoreStateRow<TPayload> | null>;
  listByTenant(
    tenantId: string,
    limit?: number,
    options?: { status?: CoreExecutionStatus; search?: string },
  ): Promise<CoreStateRow<TPayload>[]>;
  insert(input: {
    id: string;
    tenant_id: string;
    actor_id: string;
    idempotency_key: string;
    status: CoreExecutionStatus;
    payload_json: TPayload;
    audit_checksum: string;
  }): Promise<CoreStateRow<TPayload>>;
  updateWithOptimisticLock(input: {
    tenantId: string;
    id: string;
    expectedVersion: number;
    status: CoreExecutionStatus;
    payload_json: TPayload;
    audit_checksum: string;
  }): Promise<CoreStateRow<TPayload> | null>;
  deleteById(tenantId: string, id: string): Promise<boolean>;
  recordUsage(entry: Omit<UsageLedgerEntry, "id" | "created_at">): Promise<void>;
  getTotalConsumedUnits(tenantId: string, featureId: string): Promise<number>;
}

export interface CloudEventEnvelope<TData = Record<string, unknown>> {
  specversion: "1.0";
  id: string;
  source: string;
  type: string;
  subject: string;
  time: string;
  datacontenttype: "application/json";
  tenantid: string;
  auditchecksum: string;
  data: TData;
}

export class DomainError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    status: number,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map((item) => canonicalJson(item)).join(",") + "]";
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return (
    "{" +
    keys
      .filter((k) => obj[k] !== undefined)
      .map((k) => JSON.stringify(k) + ":" + canonicalJson(obj[k]))
      .join(",") +
    "}"
  );
}

export function computeSha256Hex(value: unknown): string {
  const serialized = typeof value === "string" ? value : canonicalJson(value);
  return crypto.createHash("sha256").update(serialized, "utf8").digest("hex");
}

export function computeHmacSha256Hex(value: unknown, secret: string): string {
  const serialized = typeof value === "string" ? value : canonicalJson(value);
  return crypto
    .createHmac("sha256", secret)
    .update(serialized, "utf8")
    .digest("hex");
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  if (!a.length || a.length !== b.length || a.length % 2 !== 0 ||
    !/^[0-9a-f]+$/i.test(a) || !/^[0-9a-f]+$/i.test(b)) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
  } catch {
    return false;
  }
}

export function encryptAes256Gcm(
  plaintext: string,
  secretMaterial: string,
  aad?: string,
): { iv: string; tag: string; ciphertext: string; kdf?: "hkdf-sha256" } {
  const iv = crypto.randomBytes(12);
  const key = Buffer.from(
    crypto.hkdfSync("sha256", secretMaterial, iv, "rj-interview-aes-256-gcm-v1", 32),
  );
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  if (aad) {
    cipher.setAAD(Buffer.from(aad, "utf8"));
  }
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    ciphertext: encrypted.toString("base64"),
    kdf: "hkdf-sha256",
  };
}

export function decryptAes256Gcm(
  bundle: { iv: string; tag: string; ciphertext: string; kdf?: "hkdf-sha256" },
  secretMaterial: string,
  aad?: string,
): string {
  const ivBuf = Buffer.from(bundle.iv, "base64");
  const key =
    bundle.kdf === "hkdf-sha256"
      ? Buffer.from(
          crypto.hkdfSync("sha256", secretMaterial, ivBuf, "rj-interview-aes-256-gcm-v1", 32),
        )
      : crypto.createHash("sha256").update(secretMaterial, "utf8").digest();
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, ivBuf);
  if (aad) {
    decipher.setAAD(Buffer.from(aad, "utf8"));
  }
  decipher.setAuthTag(Buffer.from(bundle.tag, "base64"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(bundle.ciphertext, "base64")),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}

export function verifyEd25519Signature(
  payload: unknown,
  signatureBase64: string,
  publicKeyPem: string,
): boolean {
  try {
    const serialized = typeof payload === "string" ? payload : canonicalJson(payload);
    return crypto.verify(
      null,
      Buffer.from(serialized, "utf8"),
      publicKeyPem,
      Buffer.from(signatureBase64, "base64"),
    );
  } catch {
    return false;
  }
}

export function buildCloudEvent<TData>(input: {
  source: string;
  type: string;
  subject: string;
  tenantId: string;
  auditChecksum: string;
  data: TData;
}): CloudEventEnvelope<TData> {
  return {
    specversion: "1.0",
    id: crypto.randomUUID(),
    source: input.source,
    type: input.type,
    subject: input.subject,
    time: new Date().toISOString(),
    datacontenttype: "application/json",
    tenantid: input.tenantId,
    auditchecksum: input.auditChecksum,
    data: input.data,
  };
}

export interface DagNode {
  id: string;
  dependsOn: string[];
}

/**
 * Kahn's algorithm topological sort + cycle detector.
 * Throws DomainError(400, "DAG_CYCLE_DETECTED") if any cycle or missing dependency exists.
 */
export function validateAndSortDag(nodes: DagNode[], maxNodes = 128): string[] {
  if (nodes.length > maxNodes) {
    throw new DomainError(
      "DAG_COMPLEXITY_EXCEEDED",
      `DAG exceeds maximum allowed node count (${maxNodes}).`,
      400,
    );
  }

  const nodeIds = new Set<string>();
  for (const node of nodes) {
    if (nodeIds.has(node.id)) {
      throw new DomainError(
        "DAG_DUPLICATE_NODE",
        `Duplicate DAG node identifier: ${node.id}`,
        400,
      );
    }
    nodeIds.add(node.id);
  }

  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();
  for (const node of nodes) {
    inDegree.set(node.id, 0);
    adjacency.set(node.id, []);
  }

  for (const node of nodes) {
    for (const dep of node.dependsOn) {
      if (!nodeIds.has(dep)) {
        throw new DomainError(
          "DAG_MISSING_DEPENDENCY",
          `Node '${node.id}' references unknown dependency '${dep}'.`,
          400,
        );
      }
      adjacency.get(dep)!.push(node.id);
      inDegree.set(node.id, (inDegree.get(node.id) ?? 0) + 1);
    }
  }

  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }
  queue.sort();

  const order: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift()!;
    order.push(current);
    const nextNodes = adjacency.get(current) ?? [];
    for (const next of nextNodes) {
      const updated = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, updated);
      if (updated === 0) {
        queue.push(next);
        queue.sort();
      }
    }
  }

  if (order.length !== nodes.length) {
    throw new DomainError(
      "DAG_CYCLE_DETECTED",
      "Cycle detected in workflow/rule DAG; execution rejected.",
      400,
    );
  }

  return order;
}

/**
 * Per-tenant sliding-window circuit breaker (SES-2: 5 failures / 30s window, 15s cooldown).
 */
export class TenantCircuitBreaker {
  /** Production path. One fenced PostgreSQL state across workers. */
  static readonly shared = createPostgresTenantCircuitBreaker;

  private readonly failureTimestamps = new Map<string, number[]>();
  private readonly openedAt = new Map<string, number>();
  private readonly degradedTenants = new Set<string>();

  /** @deprecated Process-only secondary guard for existing synchronous feature callers. */
  constructor(
    private readonly failureThreshold = 5,
    private readonly windowMs = 30_000,
    private readonly cooldownMs = 15_000,
  ) {}

  setTenantDegraded(tenantId: string, degraded: boolean): void {
    if (degraded) {
      this.degradedTenants.add(tenantId);
    } else {
      this.degradedTenants.delete(tenantId);
    }
  }

  isOpen(tenantId: string, nowMs = Date.now()): boolean {
    if (this.degradedTenants.has(tenantId)) return true;
    const opened = this.openedAt.get(tenantId);
    if (opened === undefined) return false;
    if (nowMs - opened >= this.cooldownMs) {
      this.openedAt.delete(tenantId);
      return false;
    }
    return true;
  }

  recordFailure(tenantId: string, nowMs = Date.now()): boolean {
    const cutoff = nowMs - this.windowMs;
    const recent = (this.failureTimestamps.get(tenantId) ?? []).filter(
      (ts) => ts >= cutoff,
    );
    recent.push(nowMs);
    this.failureTimestamps.set(tenantId, recent);
    if (recent.length >= this.failureThreshold) {
      this.openedAt.set(tenantId, nowMs);
      return true;
    }
    return false;
  }

  recordSuccess(tenantId: string): void {
    this.failureTimestamps.delete(tenantId);
    this.openedAt.delete(tenantId);
  }
}

/**
 * Per-tenant adaptive token-bucket rate limiter returning 429 metadata on exhaustion.
 */
export class TenantTokenBucketLimiter {
  /** Production path. One fenced PostgreSQL state across workers. */
  static readonly shared = createPostgresTenantRateLimiter;

  private readonly buckets = new Map<
    string,
    { tokens: number; lastRefillMs: number }
  >();

  /** @deprecated Process-only secondary guard for existing synchronous feature callers. */
  constructor(
    private readonly capacity = 60,
    private readonly refillPerSecond = 2,
  ) {}

  consume(
    tenantId: string,
    cost = 1,
    nowMs = Date.now(),
  ): { allowed: boolean; remaining: number; retryAfterSeconds: number } {
    const existing = this.buckets.get(tenantId) ?? {
      tokens: this.capacity,
      lastRefillMs: nowMs,
    };
    const elapsedSec = Math.max(0, (nowMs - existing.lastRefillMs) / 1000);
    const refilled = Math.min(
      this.capacity,
      existing.tokens + elapsedSec * this.refillPerSecond,
    );

    if (refilled < cost) {
      this.buckets.set(tenantId, { tokens: refilled, lastRefillMs: nowMs });
      const needed = cost - refilled;
      return {
        allowed: false,
        remaining: Math.floor(refilled),
        retryAfterSeconds: Math.max(1, Math.ceil(needed / this.refillPerSecond)),
      };
    }

    const remaining = refilled - cost;
    this.buckets.set(tenantId, { tokens: remaining, lastRefillMs: nowMs });
    return {
      allowed: true,
      remaining: Math.floor(remaining),
      retryAfterSeconds: 0,
    };
  }
}

/**
 * Formats an SSE (Server-Sent Events) progress stream response with Cache-Control: no-store.
 */
export function buildSseProgressResponse(
  events: Array<{ event: string; data: unknown }>,
): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const item of events) {
        const chunk = `event: ${item.event}\ndata: ${JSON.stringify(item.data)}\n\n`;
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
