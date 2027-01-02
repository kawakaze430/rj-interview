import assert from "node:assert/strict";
import test from "node:test";
import { isWhiteboardSchemaV1, streamWhiteboardMutation } from "../core/coding/whiteboard_mutation_stream";

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { release, promise };
}
const start = { event: "delta_reconciling", data: { schemaVersion: 1 } };
const terminal = (error: unknown) => Promise.resolve({
  error: { code: error instanceof Error ? "VERSION_CONFLICT" : "INTERNAL_ERROR" },
});

test("rejects explicit unsupported whiteboard versions before mutation", () => {
  for (const input of [{}, { schemaVersion: 1 }]) assert.equal(isWhiteboardSchemaV1(input), true);
  for (const scheme of [2, "1", null, false]) {
    assert.equal(isWhiteboardSchemaV1({ schemaVersion: scheme }), false);
  }
});

test("publishes start while persistence is blocked and completes after it", { timeout: 2000 }, async () => {
  const db = gate();
  const response = streamWhiteboardMutation(start, async emit => {
    await db.promise;
    emit({ event: "delta_applied", data: { version: 2 } });
    emit({ event: "done", data: { version: 2 } });
  }, terminal);
  assert.match(response.headers.get("Content-Type") ?? "", /^text\/event-stream/);
  const reader = response.body!.getReader();
  const decode = (value?: Uint8Array) => new TextDecoder().decode(value);
  try {
    assert.match(decode((await reader.read()).value), /^event: delta_reconciling/);
    db.release();
    assert.match(decode((await reader.read()).value), /^event: delta_applied/);
    assert.match(decode((await reader.read()).value), /^event: done/);
    assert.equal((await reader.read()).done, true);
  } finally {
    db.release();
    await reader.cancel();
  }
});

test("reports a safe terminal error instead of claiming a rejected write succeeded", async () => {
  const response = streamWhiteboardMutation(start, async () => {
    throw new Error("private details");
  }, terminal);
  const content = await response.text();
  assert.match(content, /event: error\ndata: .*VERSION_CONFLICT/);
  assert.doesNotMatch(content, /private details|event: done/);
});

test("disconnect stops frames but an in-flight mutation still finishes", { timeout: 2000 }, async () => {
  const db = gate();
  const settled = gate();
  const response = streamWhiteboardMutation(start, async emit => {
    await db.promise;
    emit({ event: "done", data: {} });
    settled.release();
  }, terminal);
  await response.body!.cancel();
  db.release();
  await settled.promise;
});
