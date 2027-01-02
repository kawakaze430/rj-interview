import assert from "node:assert/strict";
import test from "node:test";
import { buildInitialWhiteboardState } from "../core/coding/coding_whiteboard_system_design_sim_adapter";

test("boards reject duplicate nodes, duplicate edges and orphaned endpoints", () => {
  const node = { id: "api", label: "API", kind: "service", x: 0, y: 1 };
  const db = { ...node, id: "db" };
  const edge = { from: node.id, to: db.id };
  const input = { sessionTitle: "Design", language: "architecture" as const,
    clientId: "browser", codeSnapshot: "", nodes: [node, db], edges: [edge] };
  assert.equal(buildInitialWhiteboardState(input).edges.length, 1);
  for (const invalid of [{ nodes: [node] }, { nodes: [node, db, db] }, { edges: [edge, edge] }]) {
    assert.throws(() => buildInitialWhiteboardState({ ...input, ...invalid }), { code: "INVALID_GRAPH" });
  }
});
