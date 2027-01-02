import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { connect } from "node:http2";
import { createStudioGrpc, encodeMessage, messages } from "../core/shared/studio_grpc";

test("gRPC framing survives arbitrary fragmentation, Unicode and coalesced messages", async () => {
  const examples = [{ text: "世界".repeat(500) }, { score: 0 }, { id: "end" }];
  const wire = Buffer.concat(examples.map(encodeMessage));
  async function* split() {
    yield wire.subarray(0, 2);
    yield wire.subarray(2, 8);
    yield wire.subarray(8);
  }
  const decoded = [];
  for await (const item of messages(split())) decoded.push(item);
  assert.deepEqual(decoded, examples);
  for (const broken of [wire.subarray(0, -1), Buffer.from([0, 255, 255, 255, 255])]) {
    async function* invalid() { yield broken; }
    await assert.rejects(async () => {
      for await (const entry of messages(invalid())) assert.ok(entry);
    });
  }
});

test("loopback transport enforces credentials, ordered messages and terminal trailers", async (t) => {
  const server = createStudioGrpc("/test", false, async ({ input, workspace }) => ({
    status: 200, body: { workspace, input },
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const client = connect("http://127.0.0.1:" + addr.port);
  t.after(() => { client.destroy(); server.close(); });
  for (const authorized of [false, true]) {
    const stream = client.request({
      ":path": "/test", ":method": "POST", "content-type": "application/grpc",
      "x-workspace-id": "alpha", ...(authorized ? { authorization: "Bearer example" } : {}),
    });
    const trailers = once(stream, "trailers");
    stream.end(Buffer.concat([encodeMessage(1), encodeMessage(2)]));
    const rows = [];
    for await (const item of messages(stream)) rows.push(item);
    assert.equal((await trailers)[0]["grpc-status"], authorized ? "0" : "16");
    assert.deepEqual(rows, authorized ? [{ workspace: "alpha", input: 1 }, { workspace: "alpha", input: 2 }] : []);
  }
});
