import test from "node:test";
import assert from "node:assert/strict";
import { boardChannel, decodeBoardFrame } from "../core/coding/board-channel";

const encode = (value: unknown) => Buffer.from(JSON.stringify({ schemaVersion: 1, ...Object(value) }));
const id = "11111111-1111-4111-8111-111111111111";
const join = encode({ type: "join", authorization: "Bearer abc", workspace: "ws", id });

test("corrupt and oversized frames fail before dispatch", () => {
  for (const frame of [Buffer.from([255]), Buffer.alloc(524289), encode({ schemaVersion: 2 })]) {
    assert.throws(() => decodeBoardFrame(frame));
  }
});

test("a channel binds one authorized snapshot and rechecks access on sync and reconnect", async () => {
  let revoked = false;
  const handlers = {
    async GET(request: Request) {
      assert.equal(request.headers.get("authorization"), "Bearer abc");
      assert.equal(new URL(request.url).searchParams.get("workspace"), "ws");
      return new Response(null, { status: revoked ? 403 : 200 });
    },
    async PATCH(request: Request) {
      assert.equal((await request.json()).id, id);
      assert.equal(request.headers.get("authorization"), "Bearer abc");
      return new Response(null, { status: 409 });
    },
  };
  const channel = boardChannel(handlers);
  assert.equal((await channel.receive(encode({ type: "sync" }))).status, 401);
  assert.equal((await channel.receive(join)).status, 200);
  assert.equal((await channel.receive(encode({ type: "delta", id: "other" }))).status, 400);
  assert.equal((await channel.receive(encode({ type: "delta", id }))).status, 409);
  revoked = true;
  assert.equal((await channel.read()).status, 403);
  const reconnect = boardChannel(handlers);
  assert.equal((await reconnect.receive(join)).status, 403);
  assert.equal(reconnect.key, undefined);
});
