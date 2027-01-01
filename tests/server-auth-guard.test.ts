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

test("ambiguous, malformed and expired credentials cannot fall back to a session", async () => {
  const lookup = makeLookup({
    async getSessionUser() { return { id: "session-user" }; },
    async findApiKey() { return { userId: "key-user", isActive: true, expiresAt: "invalid" }; },
    async findPrimaryMembership() { return { workspaceId: "w", role: "OWNER" }; },
  });
  const cases: Record<string, string>[] = [
    { authorization: "Bearer dlv_one", "x-api-key": "dlv_two" },
    { authorization: "Bearer dlv_one, Bearer dlv_two" },
    { authorization: "Bearer dlv_one" }, { "x-api-key": "invalid" }, { authorization: "Basic invalid" },
  ];
  for (const headers of cases) {
    const result = await authenticateServerRequest(new Request("https://app.test/", { headers }), { lookup });
    assert.equal(result.ok, false);
    assert.equal(result.response.status, 401);
  }
  const denied = await authenticateServerRequest(new Request("https://app.test/", {
    method: "POST", headers: { origin: "https://other.test" },
  }), { lookup });
  assert.equal(denied.ok, false);
  assert.equal(denied.response.status, 403);
});

test("workspace admission follows RBAC, fails closed and returns bounded retry metadata", async () => {
  const seen: string[] = [];
  const lookup = makeLookup({
    async getSessionUser() { return { id: "user" }; },
    async findPrimaryMembership() { return { workspaceId: "real", role: "VIEWER" }; },
    async admitWorkspace(id) {
      seen.push(id);
      return { allowed: false, retryAfterSeconds: 7, remaining: 0 };
    },
  });
  const request = new Request("https://app.test/", { headers: { "x-tenant-id": "fake" } });
  const denied = await authenticateServerRequest(request, { lookup, requiredPermission: "core:write" });
  assert.equal(denied.ok, false);
  assert.equal(denied.response.status, 403);
  assert.equal(seen.length, 0);
  const limited = await authenticateServerRequest(request, { lookup });
  assert.equal(limited.ok, false);
  assert.equal(limited.response.status, 429);
  assert.equal(limited.response.headers.get("retry-after"), "7");
  assert.deepEqual(seen, ["real"]);
  lookup.admitWorkspace = async () => { throw new Error("private diagnostic"); };
  const unavailable = await authenticateServerRequest(request, { lookup });
  assert.equal(unavailable.ok, false);
  assert.equal(unavailable.response.status, 503);
  assert.equal(unavailable.response.headers.get("cache-control"), "no-store");
  assert.doesNotMatch(await unavailable.response.text(), /private diagnostic/);
});

test("an explicit mobile bearer cannot fall through to a different cookie principal", async () => {
  const lookup = makeLookup({
    async getSessionUser() { return { id: "browser" }; },
    async getBearerUser(token) { return token === "mobile-token" ? { id: "mobile" } : null; },
    async findPrimaryMembership() { return { workspaceId: "workspace", role: "MEMBER" }; },
  });
  const call = (token: string) => authenticateServerRequest(
    new Request("https://app.test/", { headers: { authorization: "Bearer " + token } }), { lookup },
  );
  const bad = await call("invalid-token");
  assert.equal(bad.ok, false);
  assert.equal(bad.response.status, 401);
  const valid = await call("mobile-token");
  assert.equal(valid.ok, true);
  assert.equal(valid.principal.actorId, "mobile");
});

test("browser mutations use the configured public origin across internal listeners", async () => {
  const old = process.env.NEXT_PUBLIC_APP_URL;
  const lookup = makeLookup({
    async getSessionUser() { return { id: "browser" }; },
    async findPrimaryMembership() { return { workspaceId: "real", role: "MEMBER" }; },
  });
  const check = async (origin: string, site = "same-origin") => {
    const req = new Request("http://localhost:3000/api", {
      method: "POST", headers: { origin, "sec-fetch-site": site, "x-forwarded-host": "evil.test" },
    });
    return (await authenticateServerRequest(req, { lookup, requiredPermission: "core:write" })).ok;
  };
  try {
    process.env.NEXT_PUBLIC_APP_URL = "https://studio.test/";
    assert.equal(await check("https://studio.test"), true);
    assert.equal(await check("https://studio.test", "cross-site"), false);
    assert.equal(await check("https://evil.test"), false);
    assert.equal(await check("http://localhost:3000"), false);
    process.env.NEXT_PUBLIC_APP_URL = "invalid";
    assert.equal(await check("null"), false);
  } finally {
    if (old === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = old;
  }
});
