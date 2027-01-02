import type { Actor } from "../core/review/access";

export function actor(n: number, role: Actor["role"] = "MEMBER"): Actor {
  return { actorId: "00000000-0000-0000-0000-000000000" + n, tenantId: "00000000-0000-0000-0000-000000000101",
    role, authMethod: "session", permissions: ["core:read", "core:write"] };
}
