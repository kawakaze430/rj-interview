import { createHash } from "node:crypto";

type BoardHandlers = {
  GET(request: Request): Promise<Response>;
  PATCH(request: Request): Promise<Response>;
};

export function decodeBoardFrame(bytes: Uint8Array) {
  if (!bytes.byteLength || bytes.byteLength > 512 * 1024) throw new RangeError("invalid length");
  const frame = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  if (!frame || Array.isArray(frame) || typeof frame !== "object" || frame.schemaVersion !== 1) {
    throw new SyntaxError("invalid frame");
  }
  return frame as Record<string, unknown>;
}

export function boardChannel(handlers: BoardHandlers) {
  let target: { url: URL; authorization: string; key: string; id: string } | undefined;
  async function read() {
    if (!target) return new Response(null, { status: 401 });
    return handlers.GET(new Request(target.url, {
      headers: { authorization: target.authorization },
    }));
  }
  return {
    get readerKey() {
      if (!target) return undefined;
      return createHash("sha256").update(target.url.href).update("\0").update(target.authorization).digest("hex");
    },
    get key() { return target?.key; },
    read,
    async receive(bytes: Uint8Array) {
      const message = decodeBoardFrame(bytes);
      if (!target) {
        const { workspace, id, authorization } = message;
        if (message.type !== "join" || typeof workspace !== "string" || !/^[\w-]{1,128}$/.test(workspace) ||
            typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id) ||
            typeof authorization !== "string" || !/^Bearer [^,\s]{1,8192}$/.test(authorization)) {
          return new Response(null, { status: 401 });
        }
        const url = new URL("http://localhost/api/v2/rj_interview/coding-whiteboard-system-design-sim");
        url.searchParams.set("workspace", workspace);
        url.searchParams.set("id", id);
        const result = await handlers.GET(new Request(url, { headers: { authorization } }));
        if (result.ok) target = { url, id, key: workspace + ":" + id, authorization };
        return result;
      }
      if (message.type === "sync") return read();
      if (message.type !== "delta" || message.id !== target.id) {
        return new Response(null, { status: 400 });
      }
      return handlers.PATCH(new Request(target.url, {
        method: "PATCH",
        headers: { authorization: target.authorization, "content-type": "application/json" },
        body: JSON.stringify(message),
      }));
    },
  };
}
