import { once } from "node:events";
import { WebSocket } from "ws";
import assert from "node:assert/strict";
import test from "node:test";
import { createBoardServer } from "../server/board-server";
import { createCodingWhiteboardRouteHandlers } from "../src/app/api/v2/rj_interview/coding-whiteboard-system-design-sim/handlers";
import type { WhiteboardStatePayload } from "../core/coding/coding_whiteboard_system_design_sim_schema";
import { createMockAuthLookup, createMockCoreStateRepository, makeAuthRequest } from "./helpers/batch1-test-harness";

test("binary deltas reach fifty authenticated peers and persist one revision", { timeout: 15000 }, async t => {
  const workspace = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const apiKey = "dlv_board_local";
  const repository = createMockCoreStateRepository<WhiteboardStatePayload>();
  const handlers = createCodingWhiteboardRouteHandlers({
    repository,
    authLookup: createMockAuthLookup([{ apiKey, userId: "owner", tenantId: workspace, role: "OWNER" }]),
  });
  const create = await handlers.POST(makeAuthRequest("/api/v2/rj_interview/coding-whiteboard-system-design-sim", {
    method: "POST", apiKey, headers: { "idempotency-key": "relay-fixture" },
    body: { sessionTitle: "Relay", language: "architecture", clientId: "actor", nodes: [], edges: [] },
  }));
  assert.equal(create.status, 201);
  const { session: { id } } = await create.json() as { session: { id: string } };
  const server = createBoardServer(handlers, 0);
  const clients: WebSocket[] = [];
  t.after(() => {
    for (const client of clients) client.terminate();
    for (const peer of server.clients) peer.terminate();
    server.close();
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = "ws://127.0.0.1:" + address.port + "/r04/board";
  const receive = async (client: WebSocket) => {
    const [bytes, binary] = await once(client, "message");
    assert.equal(binary, true);
    return JSON.parse(bytes.toString()) as {
      status: number; snapshot: { version: number; payload_json: WhiteboardStatePayload };
    };
  };
  await Promise.all(Array.from({ length: 51 }, async () => {
    const socket = new WebSocket(url);
    clients.push(socket);
    await once(socket, "open");
    const incoming = receive(socket);
    socket.send(Buffer.from(JSON.stringify({
      schemaVersion: 1, type: "join", id, workspace, authorization: "Bearer " + apiKey,
    })));
    assert.equal((await incoming).snapshot.version, 1);
  }));
  const started = performance.now();
  const arrivals = clients.map(async socket => {
    const frame = await receive(socket);
    const elapsed = performance.now() - started;
    assert.equal(frame.status, 200);
    assert.equal(frame.snapshot.version, 2);
    assert.equal(frame.snapshot.payload_json.nodes[0].id, "database");
    return elapsed;
  });
  clients[0].send(Buffer.from(JSON.stringify({
    schemaVersion: 1, type: "delta", id, clientId: "actor", expectedVersion: 1,
    lamportClock: 2, vectorClock: { actor: 2 },
    operations: [{ op: "upsert_node", targetId: "database", data: { label: "Store" } }],
  })));
  const times = (await Promise.all(arrivals)).sort((a, b) => a - b);
  const p95 = times[Math.ceil(times.length * 0.95) - 1];
  t.diagnostic("binary fan-out P95 ms " + p95.toFixed(1));
  assert.equal((await repository.findById(workspace, id))?.version, 2);
  assert.ok(p95 < 45, "whiteboard propagation exceeded 45 ms P95");
});
