import crypto from "node:crypto";
import {
  computeSha256Hex,
  type CoreStateRepository,
} from "../../core/shared/production_kernel";
import { createSupabaseStateRepository } from "../../core/shared/supabase_state_repository";
import {
  BI_TABLE_NAME,
  BI_WIDGET_RENDER_SLA_MS,
  type CreateReportScheduleParsed,
  type EmbedJwtMetadata,
  type ReportSchedulePayload,
} from "./r37_embedded_analytics_executive_dashboards_schema";

export function createReportScheduleSupabaseRepository(): CoreStateRepository<ReportSchedulePayload> {
  return createSupabaseStateRepository<ReportSchedulePayload>(BI_TABLE_NAME);
}

let cachedEphemeralKeyPair: { privateKey: string; publicKey: string; keyId: string } | null = null;

function getSigningKey(): { privateKey: string; keyId: string; keySource: "env_pem" | "ephemeral_rsa2048" } {
  const envPem = process.env.EMBED_JWT_PRIVATE_KEY?.trim();
  if (envPem && envPem.includes("BEGIN")) {
    const keyId = crypto.createHash("sha256").update(envPem, "utf8").digest("hex").slice(0, 16);
    return { privateKey: envPem, keyId, keySource: "env_pem" };
  }
  if (!cachedEphemeralKeyPair) {
    const pair = crypto.generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const keyId = crypto.createHash("sha256").update(pair.publicKey, "utf8").digest("hex").slice(0, 16);
    cachedEphemeralKeyPair = {
      privateKey: pair.privateKey,
      publicKey: pair.publicKey,
      keyId,
    };
  }
  return {
    privateKey: cachedEphemeralKeyPair.privateKey,
    keyId: cachedEphemeralKeyPair.keyId,
    keySource: "ephemeral_rsa2048",
  };
}

export function getEmbedPublicKeyPem(): string | null {
  return cachedEphemeralKeyPair?.publicKey ?? null;
}

function base64UrlEncode(value: Buffer | string): string {
  return Buffer.from(value).toString("base64url");
}

export function mintRs256EmbedJwt(params: {
  tenantId: string;
  actorId: string;
  dashboardTitle: string;
  widgets: readonly string[];
  ttlSeconds: number;
}): EmbedJwtMetadata {
  const { privateKey, keyId, keySource } = getSigningKey();
  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = nowSec + params.ttlSeconds;

  const header = { alg: "RS256", typ: "JWT", kid: keyId };
  const claims = {
    iss: "rj-interview-bi-embed",
    sub: params.actorId,
    tid: params.tenantId,
    dashboard: params.dashboardTitle,
    widgets: params.widgets,
    iat: nowSec,
    exp: expSec,
    jti: crypto.randomUUID(),
  };

  const signingInput = `${base64UrlEncode(JSON.stringify(header))}.${base64UrlEncode(JSON.stringify(claims))}`;
  const signature = crypto.sign("RSA-SHA256", Buffer.from(signingInput, "utf8"), privateKey);
  const token = `${signingInput}.${base64UrlEncode(signature)}`;

  return {
    algorithm: "RS256",
    token,
    keyId,
    issuedAt: new Date(nowSec * 1000).toISOString(),
    expiresAt: new Date(expSec * 1000).toISOString(),
    keySource,
  };
}

export function buildReportSchedulePayload(
  input: CreateReportScheduleParsed,
  tenantId: string,
  actorId: string,
  degradedMode: boolean,
): ReportSchedulePayload {
  getSigningKey();
  const startedAt = performance.now();
  const embedJwt = mintRs256EmbedJwt({
    tenantId,
    actorId,
    dashboardTitle: input.dashboardTitle,
    widgets: input.widgets,
    ttlSeconds: input.embedTtlSeconds,
  });
  const widgetRenderMs = Number((performance.now() - startedAt).toFixed(3));

  return {
    dashboardTitle: input.dashboardTitle,
    widgets: [...new Set(input.widgets)],
    cadence: input.cadence,
    filters: input.filters,
    embedJwt,
    widgetRenderMs,
    withinRenderSla: widgetRenderMs < BI_WIDGET_RENDER_SLA_MS,
    paused: false,
    degradedMode,
    reviewerNotes: null,
  };
}

export function computeReportScheduleChecksum(
  id: string,
  tenantId: string,
  actorId: string,
  status: string,
  payload: ReportSchedulePayload,
): string {
  return computeSha256Hex({ id, tenantId, actorId, status, payload });
}
