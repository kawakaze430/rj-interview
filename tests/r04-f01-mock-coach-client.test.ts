import assert from "node:assert/strict";
import test from "node:test";
import { readCoachCreation, readCoachSession } from "../src/components/interview-studio/mock-coach-client";

const session = { id: "id", version: 1, payload_json: { checkpoints: [], compiledExecutionOrder: ["intro"], targetRole: "Ingénieur" } };
function stream(text: string) {
  const bytes = new TextEncoder().encode(text);
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  }), { headers: { "Content-Type": "text/event-stream" } });
}

test("reads split CRLF frames and UTF-8, including accepted and completed events", async () => {
  let handled = 0;
  const response = stream(': keepalive\r\n\r\nevent: progress\r\ndata: {"stage":"accepted"}\r\n\r\n'
    + `event: completed\r\ndata: ${JSON.stringify({ record: session })}\r\n\r\n`);
  assert.deepEqual(await readCoachCreation(response, () => handled++), session);
  assert.equal(handled, 1);
});

test("surfaces an error frame rather than accepting event-stream HTTP 200", async () => {
  const response = stream('event: error\ndata: {"error":{"message":"Try again later"}}\n\n');
  await assert.rejects(readCoachCreation(response, () => {}), /Try again later/);
});

test("rejects a truncated stream without a terminal event", async () => {
  const response = stream('event: progress\ndata: {"stage":"accepted"}\n\n');
  await assert.rejects(readCoachCreation(response, () => {}), /ended before/);
});

test("handles a JSON validation error before the stream opens", async () => {
  const response = Response.json({ error: { message: "Invalid question" } }, { status: 400 });
  await assert.rejects(readCoachCreation(response, () => {}), /Invalid question/);
});

test("reads a saved answer and preserves the conflict message", async () => {
  assert.deepEqual(await readCoachSession(Response.json({ data: session })), session);
  await assert.rejects(
    readCoachSession(Response.json({ error: { message: "Version conflict" } }, { status: 409 })),
    /Version conflict/,
  );
});
