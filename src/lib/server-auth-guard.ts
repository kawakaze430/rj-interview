import crypto from "node:crypto";
import { checkRateLimit } from "./api-rate-limit";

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
  findApiKey(rawKey: string, keySha256: string): Promise<ApiKeyRecord | null>;
  touchApiKeyLastUsed(rawKey: string): Promise<void>;
  findPrimaryMembership(userId: string): Promise<MembershipRecord | null>;
  getSessionUser(): Promise<{ id: string } | null>;
  checkApiKeyRateLimit(keyFingerprint: string): Response | null;
}

function normalizeRole(role: string | null | undefined): WorkspaceRole {
  const upper = (role ?? "MEMBER").toUpperCase();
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
    async findApiKey(rawKey: string, keySha256: string): Promise<ApiKeyRecord | null> {
      const { supabaseAdmin } = await import("@/lib/supabase/admin");
      const { data: hashed } = await supabaseAdmin
        .from("api_keys")
        .select("userId, isActive, expiresAt")
        .eq("key", keySha256)
        .maybeSingle();

      if (hashed) {
        return {
          userId: String(hashed.userId),
          isActive: Boolean(hashed.isActive),
          expiresAt: hashed.expiresAt ? String(hashed.expiresAt) : null,
        };
      }

      const { data: exact } = await supabaseAdmin
        .from("api_keys")
        .select("userId, isActive, expiresAt")
        .eq("key", rawKey)
        .maybeSingle();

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
      await supabaseAdmin
        .from("api_keys")
        .update({ lastUsedAt: nowIso })
        .in("key", [keySha256, rawKey]);
    },

    async findPrimaryMembership(userId: string): Promise<MembershipRecord | null> {
      const { supabaseAdmin } = await import("@/lib/supabase/admin");
      const { data } = await supabaseAdmin
        .from("organization_members")
        .select("workspaceId, role")
        .eq("userId", userId)
        .order("workspaceId")
        .limit(1)
        .maybeSingle();

      if (!data?.workspaceId) return null;
      return {
        workspaceId: String(data.workspaceId),
        role: normalizeRole(typeof data.role === "string" ? data.role : undefined),
      };
    },

    async getSessionUser(): Promise<{ id: string } | null> {
      const { getAuthUser } = await import("@/lib/auth");
      const user = await getAuthUser();
      return user?.id ? { id: user.id } : null;
    },

    checkApiKeyRateLimit(keyFingerprint: string): Response | null {
      return checkRateLimit(keyFingerprint);
    },
  };
}

export interface AuthenticateOptions {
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

  let actorId: string | null = null;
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

    if (keyRecord.expiresAt && new Date(keyRecord.expiresAt).getTime() <= now().getTime()) {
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

    lookup.touchApiKeyLastUsed(rawKey).catch(() => undefined);
    actorId = keyRecord.userId;
    authMethod = "api_key";
  } else {
    const sessionUser = await lookup.getSessionUser();
    if (sessionUser?.id) {
      actorId = sessionUser.id;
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

  const membership = await lookup.findPrimaryMembership(actorId);
  if (!membership?.workspaceId) {
    return {
      ok: false,
      response: noStoreJson(
        {
          error: {
            code: "FORBIDDEN",
            message: "Authenticated user has no active workspace membership.",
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

  return {
    ok: true,
    principal: {
      actorId,
      tenantId: membership.workspaceId,
      role: membership.role,
      permissions,
      authMethod,
    },
  };
}
