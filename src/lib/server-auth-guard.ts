import crypto from "node:crypto";
import { checkRateLimit } from "./api-rate-limit";

import { TenantCircuitBreaker, TenantTokenBucketLimiter } from "../../core/shared/production_kernel";

const admissionCircuit = TenantCircuitBreaker.shared("studio.admission");
const workspaceBucket = TenantTokenBucketLimiter.shared("studio.api");

export async function admitWorkspace(tenantId: string) {
  return admissionCircuit.run(tenantId, () => workspaceBucket.consume(tenantId));
}

export type WorkspaceRole = "OWNER" | "ADMIN" | "MEMBER" | "VIEWER";

export type CorePermission =
  | "core:read"
  | "core:write"
  | "core:admin"
  | "core:delete";

const ROLE_PERMISSIONS: Record<WorkspaceRole, readonly CorePermission[]> = {
  OWNER: ["core:read", "core:write", "core:admin", "core:delete"],
  ADMIN: ["core:read", "core:write", "core:admin", "core:delete"],
  MEMBER: ["core:read", "core:write"],
  VIEWER: ["core:read"],
};

export const SPOOFABLE_IDENTITY_HEADERS = [
  "x-tenant-id",
  "x-actor-id",
  "x-actor-roles",
  "x-actor-permissions",
] as const;

export interface AuthenticatedPrincipal {
  actorId: string;
  tenantId: string;
  role: WorkspaceRole;
  permissions: readonly CorePermission[];
  authMethod: "api_key" | "session";
  identityProvider?: string;
}

export interface ApiKeyRecord {
  userId: string;
  isActive: boolean;
  expiresAt: string | null;
}

export interface MembershipRecord {
  workspaceId: string;
  role: WorkspaceRole;
}

export interface AuthLookupPort {
  admitWorkspace?: typeof admitWorkspace;
  findApiKey(rawKey: string, keySha256: string): Promise<ApiKeyRecord | null>;
  touchApiKeyLastUsed(rawKey: string): Promise<void>;
  findPrimaryMembership(userId: string, workspaceId?: string, requireSingle?: boolean): Promise<MembershipRecord | null>;
  getBearerUser?(token: string): Promise<{ id: string; identityProvider?: string } | null>;
  getSessionUser(): Promise<{ id: string; identityProvider?: string } | null>;
  checkApiKeyRateLimit(keyFingerprint: string): Response | null;
}

// Only the server-verified Auth profile may identify its sole provider.
// An email identity linked to an enterprise provider is not SSO-only.
function verifiedIdentity(user:{id:string; app_metadata?:Record<string,unknown>}) {
  const provider=user.app_metadata?.provider, providers=user.app_metadata?.providers;
  if(typeof provider==="string" && Array.isArray(providers) && providers.length===1 && providers[0]===provider)
    return {id:user.id,identityProvider:provider};
  return {id:user.id};
}

function normalizeRole(role: string | null | undefined): WorkspaceRole {
  const upper = (role ?? "VIEWER").toUpperCase();
  if (upper === "OWNER" || upper === "ADMIN" || upper === "MEMBER" || upper === "VIEWER") {
    return upper;
  }
  return "VIEWER";
}

export function hashSecretSha256(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

export function getValidatedSigningSecret(
  env: Record<string, string | undefined> = process.env,
): string {
  const secret = env.RJ_INTERVIEW_SIGNING_SECRET?.trim();
  if (secret && secret.length >= 32) {
    return secret;
  }
  throw new Error(
    "RJ_INTERVIEW_SIGNING_SECRET environment variable must be set to at least 32 characters.",
  );
}

export function noStoreJson(
  body: unknown,
  init: { status?: number; headers?: Record<string, string> } = {},
): Response {
  const headers = new Headers(init.headers);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers,
  });
}

export function createSupabaseAuthLookup(): AuthLookupPort {
  return {
    admitWorkspace,
    async findApiKey(rawKey: string, keySha256: string): Promise<ApiKeyRecord | null> {
      const { supabaseAdmin } = await import("@/lib/supabase/admin");
      const { data: hashed, error: hashError } = await supabaseAdmin
        .from("api_keys")
        .select("userId, isActive, expiresAt")
        .eq("key", keySha256)
        .maybeSingle();

      if (hashError) throw new Error("API key lookup failed.");
      if (hashed) {
        return {
          userId: String(hashed.userId),
          isActive: Boolean(hashed.isActive),
          expiresAt: hashed.expiresAt ? String(hashed.expiresAt) : null,
        };
      }

      const { data: exact, error: exactError } = await supabaseAdmin
        .from("api_keys")
        .select("userId, isActive, expiresAt")
        .eq("key", rawKey)
        .maybeSingle();

      if (exactError) throw new Error("API key lookup failed.");
      if (!exact) return null;
      return {
        userId: String(exact.userId),
        isActive: Boolean(exact.isActive),
        expiresAt: exact.expiresAt ? String(exact.expiresAt) : null,
      };
    },

    async touchApiKeyLastUsed(rawKey: string): Promise<void> {
      const { supabaseAdmin } = await import("@/lib/supabase/admin");
      const keySha256 = hashSecretSha256(rawKey);
      const nowIso = new Date().toISOString();
      const { error } = await supabaseAdmin
        .from("api_keys")
        .update({ lastUsedAt: nowIso })
        .in("key", [keySha256, rawKey]);
      if (error) throw new Error("API key usage update failed.");
    },

    async findPrimaryMembership(userId: string, workspaceId?: string, requireSingle?: boolean): Promise<MembershipRecord | null> {
      const { supabaseAdmin } = await import("@/lib/supabase/admin");
      let query = supabaseAdmin.from("organization_members").select("workspaceId, role").eq("userId", userId);
      if (workspaceId) query = query.eq("workspaceId", workspaceId);
      const { data: memberships, error } = await query.order("workspaceId").limit(requireSingle ? 2 : 1);
      if (error) throw new Error("Membership lookup failed.");
      if (memberships?.length !== 1) return null;
      const data = memberships[0];
      if (!data?.workspaceId) return null;
      return {
        workspaceId: String(data.workspaceId),
        role: normalizeRole(typeof data.role === "string" ? data.role : undefined),
      };
    },

    async getBearerUser(token: string) {
      const { supabaseAdmin } = await import("@/lib/supabase/admin");
      const { data, error } = await supabaseAdmin.auth.getUser(token);
      if (error || !data.user?.id) return null;
      return verifiedIdentity(data.user);
    },

    async getSessionUser(): Promise<{ id: string; identityProvider?: string } | null> {
      const { getAuthUser } = await import("@/lib/auth");
      const user = await getAuthUser();
      return user?.id ? verifiedIdentity(user) : null;
    },

    checkApiKeyRateLimit(keyFingerprint: string): Response | null {
      return checkRateLimit(keyFingerprint);
    },
  };
}

export interface AuthenticateOptions {
  workspaceId?: string;
  explicitWorkspace?: boolean;
  requiredPermission?: CorePermission;
  lookup?: AuthLookupPort;
  now?: () => Date;
}

export type AuthGuardResult =
  | { ok: true; principal: AuthenticatedPrincipal }
  | { ok: false; response: Response };

/**
 * Centralized fail-closed server-side authentication, tenant resolution, and RBAC guard.
 * Never trusts spoofable client headers (x-tenant-id, x-actor-id, x-actor-roles, x-actor-permissions).
 */
export async function authenticateServerRequest(
  request: Request,
  options: AuthenticateOptions = {},
): Promise<AuthGuardResult> {
  try {
    return await authenticate(request, options);
  } catch {
    console.error("Workspace authentication or admission unavailable");
    return { ok: false, response: noStoreJson(
      { error: { code: "SERVICE_UNAVAILABLE", message: "Could not verify workspace access." } },
      { status: 503, headers: { "Retry-After": "15" } },
    ) };
  }
}

// Next can reconstruct the request URL from an internal listener address.
// Only the deployment configuration can supply an alternative browser origin.
function matchesSessionOrigin(request: Request, origin: string) {
  const publicUrl = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (!publicUrl) return new URL(request.url).origin === origin;
  try {
    const trusted = new URL(publicUrl);
    return (trusted.protocol === "https:" || trusted.protocol === "http:") &&
      !trusted.username && !trusted.password && trusted.origin === origin;
  } catch {
    return false;
  }
}

async function authenticate(request: Request, options: AuthenticateOptions): Promise<AuthGuardResult> {
  const lookup = options.lookup ?? createSupabaseAuthLookup();
  const now = options.now ?? (() => new Date());

  const authHeader =
    request.headers.get("authorization") ?? request.headers.get("Authorization");
  const xApiKeyHeader =
    request.headers.get("x-api-key") ?? request.headers.get("X-Api-Key");

  const bearerKey = authHeader?.startsWith("Bearer dlv_")
    ? authHeader.slice(7).trim()
    : null;
  const headerApiKey = xApiKeyHeader?.trim().startsWith("dlv_")
    ? xApiKeyHeader.trim()
    : null;
  const suppliedApiKey = bearerKey ?? headerApiKey;

  if ((authHeader !== null && xApiKeyHeader !== null) ||
      (xApiKeyHeader !== null && !headerApiKey) ||
      (authHeader !== null && !/^Bearer [^,\s]+$/.test(authHeader)) ||
      (suppliedApiKey && !/^dlv_[^,\s]+$/.test(suppliedApiKey))) {
    return { ok: false, response: noStoreJson(
      { error: { code: "UNAUTHORIZED", message: "Invalid or ambiguous credentials." } }, { status: 401 },
    ) };
  }
  let actorId: string | null = null;
  let identityProvider:string|undefined;
  let authMethod: "api_key" | "session" = "session";

  if (suppliedApiKey) {
    const rawKey = suppliedApiKey;
    const keySha256 = hashSecretSha256(rawKey);
    const keyRecord = await lookup.findApiKey(rawKey, keySha256);

    if (!keyRecord || !keyRecord.isActive) {
      return {
        ok: false,
        response: noStoreJson(
          { error: { code: "UNAUTHORIZED", message: "Invalid or revoked API key." } },
          { status: 401 },
        ),
      };
    }

    if (keyRecord.expiresAt !== null && !(Date.parse(keyRecord.expiresAt) > now().getTime())) {
      return {
        ok: false,
        response: noStoreJson(
          { error: { code: "UNAUTHORIZED", message: "API key has expired." } },
          { status: 401 },
        ),
      };
    }

    const limited = lookup.checkApiKeyRateLimit(keySha256);
    if (limited) {
      const headers = new Headers(limited.headers);
      headers.set("Cache-Control", "no-store");
      return {
        ok: false,
        response: new Response(limited.body, {
          status: limited.status,
          headers,
        }),
      };
    }

    lookup.touchApiKeyLastUsed(rawKey).catch(() => console.error("API key usage update failed"));
    actorId = keyRecord.userId;
    authMethod = "api_key";
  } else {
    const origin = request.headers.get("origin");
    const site = request.headers.get("sec-fetch-site");
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method) &&
        ((origin !== null && !matchesSessionOrigin(request, origin)) || site === "cross-site")) {
      return { ok: false, response: noStoreJson(
        { error: { code: "FORBIDDEN", message: "Cross-origin session mutation denied." } }, { status: 403 },
      ) };
    }
    // Explicit mobile credentials must never silently authenticate as the browser user.
    const sessionUser = authHeader
      ? await lookup.getBearerUser?.(authHeader.slice(7))
      : await lookup.getSessionUser();
    if (sessionUser?.id) {
      actorId = sessionUser.id;
      identityProvider=sessionUser.identityProvider;
      authMethod = "session";
    }
  }

  if (!actorId) {
    return {
      ok: false,
      response: noStoreJson(
        {
          error: {
            code: "UNAUTHORIZED",
            message: "Authentication required via valid session or Bearer dlv_ API key.",
          },
        },
        { status: 401 },
      ),
    };
  }

  const membership = await lookup.findPrimaryMembership(actorId, options.workspaceId, options.explicitWorkspace);
  if (!membership?.workspaceId || (options.workspaceId && membership.workspaceId !== options.workspaceId)) {
    return {
      ok: false,
      response: noStoreJson(
        {
          error: {
            code: "FORBIDDEN",
            message: "Select one workspace with an active membership.",
          },
        },
        { status: 403 },
      ),
    };
  }

  const permissions = ROLE_PERMISSIONS[membership.role];
  if (
    options.requiredPermission &&
    !permissions.includes(options.requiredPermission)
  ) {
    return {
      ok: false,
      response: noStoreJson(
        {
          error: {
            code: "FORBIDDEN",
            message: `Missing required permission: ${options.requiredPermission}`,
          },
        },
        { status: 403 },
      ),
    };
  }

  if (lookup.admitWorkspace) {
    const decision = await lookup.admitWorkspace(membership.workspaceId);
    if (!decision.allowed) {
      return { ok: false, response: noStoreJson(
        { error: { code: "RATE_LIMITED", message: "Workspace rate limit exceeded." } },
        { status: 429, headers: { "Retry-After": String(decision.retryAfterSeconds) } },
      ) };
    }
  }

  return {
    ok: true,
    principal: {
      actorId,
      tenantId: membership.workspaceId,
      role: membership.role,
      permissions,
      authMethod,
      ...(identityProvider ? {identityProvider}:{}),
    },
  };
}
