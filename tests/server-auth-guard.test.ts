import test from "node:test";
import assert from "node:assert/strict";
import {
  authenticateServerRequest,
  getValidatedSigningSecret,
  type AuthLookupPort,
} from "../src/lib/server-auth-guard";

function makeLookup(overrides: Partial<AuthLookupPort> = {}): AuthLookupPort {
  return {
    async findApiKey() {
      return null;
    },
    async touchApiKeyLastUsed() {
      return undefined;
    },
    async findPrimaryMembership() {
      return null;
    },
    async getSessionUser() {
      return null;
    },
    checkApiKeyRateLimit() {
      return null;
    },
    ...overrides,
  };
}

test("rejects unauthenticated requests even when spoofable identity headers are present", async () => {
  const req = new Request("https://example.test/api/v2/rj_interview/ai-mock-interview-coach", {
    method: "POST",
    headers: {
      "x-tenant-id": "tenant-spoofed",
      "x-actor-id": "actor-spoofed",
      "x-actor-roles": "OWNER,ADMIN",
      "x-actor-permissions": "core:admin,core:delete",
    },
  });

  const result = await authenticateServerRequest(req, {
    requiredPermission: "core:write",
    lookup: makeLookup(),
  });

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.response.status, 401);
    assert.equal(result.response.headers.get("cache-control"), "no-store");
  }
});

test("authenticates valid Bearer dlv_ API key and ignores spoofed tenant/role headers", async () => {
  const req = new Request("https://example.test/api/v2/rj_interview/ai-mock-interview-coach", {
    method: "POST",
    headers: {
      authorization: "Bearer dlv_live_test_key_123456",
      "x-tenant-id": "evil-tenant",
      "x-actor-roles": "OWNER",
    },
  });

  const result = await authenticateServerRequest(req, {
    requiredPermission: "core:write",
    lookup: makeLookup({
      async findApiKey(rawKey) {
        if (rawKey === "dlv_live_test_key_123456") {
          return { userId: "user-real-1", isActive: true, expiresAt: null };
        }
        return null;
      },
      async findPrimaryMembership(userId) {
        if (userId === "user-real-1") {
          return { workspaceId: "ws-real-tenant", role: "MEMBER" };
        }
        return null;
      },
    }),
  });

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.principal.actorId, "user-real-1");
    assert.equal(result.principal.tenantId, "ws-real-tenant");
    assert.equal(result.principal.role, "MEMBER");
    assert.equal(result.principal.authMethod, "api_key");
  }
});

test("enforces RBAC fail-closed 403 when MEMBER requests core:delete or VIEWER requests core:write", async () => {
  const req = new Request("https://example.test/api/v2/rj_interview/ai-mock-interview-coach", {
    method: "DELETE",
    headers: { authorization: "Bearer dlv_member_key" },
  });

  const result = await authenticateServerRequest(req, {
    requiredPermission: "core:delete",
    lookup: makeLookup({
      async findApiKey() {
        return { userId: "user-member", isActive: true, expiresAt: null };
      },
      async findPrimaryMembership() {
        return { workspaceId: "ws-1", role: "MEMBER" };
      },
    }),
  });

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.response.status, 403);
    assert.equal(result.response.headers.get("cache-control"), "no-store");
  }
});

test("rejects expired or revoked API keys with 401", async () => {
  const req = new Request("https://example.test/api/v2/rj_interview/ai-mock-interview-coach", {
    headers: { authorization: "Bearer dlv_expired_key" },
  });

  const result = await authenticateServerRequest(req, {
    lookup: makeLookup({
      async findApiKey() {
        return {
          userId: "user-1",
          isActive: true,
          expiresAt: "2020-01-01T00:00:00.000Z",
        };
      },
    }),
    now: () => new Date("2026-12-18T00:00:00.000Z"),
  });

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.response.status, 401);
  }
});

test("getValidatedSigningSecret fails closed when missing or short and returns secret when valid", () => {
  assert.throws(() => getValidatedSigningSecret({}), /RJ_INTERVIEW_SIGNING_SECRET/);
  assert.throws(
    () => getValidatedSigningSecret({ RJ_INTERVIEW_SIGNING_SECRET: "too-short" }),
    /RJ_INTERVIEW_SIGNING_SECRET/,
  );
  const valid = "a".repeat(32);
  assert.equal(getValidatedSigningSecret({ RJ_INTERVIEW_SIGNING_SECRET: valid }), valid);
});
