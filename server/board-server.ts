import { WebSocketServer, WebSocket } from "ws";
import { boardChannel } from "../core/coding/board-channel";

export function createBoardServer(handlers: Parameters<typeof boardChannel>[0], port = 51053) {
  const server = new WebSocketServer({
    host: "127.0.0.1", port, path: "/r04/board", maxPayload: 512 * 1024,
    perMessageDeflate: false,
  });
  type Frame = { status: number; bytes: Buffer };
  type Refresh = Map<string, Promise<Frame>>;
  const channels = new Map<WebSocket, { key: string; sync(batch: Refresh): void }>();
  const encode = async (response: Response): Promise<Frame> => {
    const snapshot = response.ok ? (await response.json()).data : undefined;
    const status = response.status;
    return { status, bytes: Buffer.from(JSON.stringify({ schemaVersion: 1, status, snapshot })) };
  };
  server.on("connection", (socket) => {
    if (server.clients.size > 256) { socket.close(1013); return; }
    const channel = boardChannel(handlers);
    const timeout = setTimeout(() => socket.close(1008), 10_000);
    socket.on("close", () => { clearTimeout(timeout); channels.delete(socket); });
    socket.on("error", () => socket.terminate());
    let queued = 0;
    let tail = Promise.resolve();
    const queue = (work: () => Promise<void>) => {
      if (++queued > 8) { socket.close(1013); return; }
      tail = tail.then(async () => {
        if (socket.readyState === WebSocket.OPEN) await work();
      }).catch(() => socket.close(1007)).finally(() => { queued--; });
    };
    const send = (response: Frame) => {
      if ([401, 403, 404].includes(response.status)) { socket.close(1008); return; }
      if (socket.bufferedAmount > 1024 * 1024) { socket.close(1013); return; }
      if (socket.readyState === WebSocket.OPEN) socket.send(response.bytes);
    };
    // Refresh only through the authenticated reader, including after a conflict.
    // Collapse a burst of notifications into the latest authorized snapshot.
    // A change that arrives during the read must schedule a follow-up read.
    let pending: Refresh | undefined;
    const sync = (batch: Refresh = new Map()) => {
      const queuedAlready = pending !== undefined;
      pending = batch;
      if (queuedAlready) return;
      queue(async () => {
        const reads = pending;
        pending = undefined;
        const identity = channel.readerKey;
        if (!identity || !reads) return;
        // One in-flight authorized GET per credential per board mutation.
        // Never reuse a response for another identity or a subsequent delta.
        let frame = reads.get(identity);
        if (!frame) {
          frame = channel.read().then(encode).finally(() => reads.delete(identity));
          reads.set(identity, frame);
        }
        send(await frame);
      });
    };
    socket.on("message", (data, binary) => {
      if (!binary || !Buffer.isBuffer(data)) { socket.close(1003); return; }
      queue(async () => {
        const response = await channel.receive(data);
        send(await encode(response));
        if (!channel.key || socket.readyState !== WebSocket.OPEN) return;
        if (!channels.has(socket)) {
          clearTimeout(timeout);
          channels.set(socket, { key: channel.key, sync });
          return;
        }
        if (response.status === 409) sync();
        if (response.ok && JSON.parse(data.toString()).type === "delta") {
          const batch: Refresh = new Map();
          for (const [peer, entry] of channels) {
            if (peer !== socket && entry.key === channel.key) entry.sync(batch);
          }
        }
      });
    });
  });
  return server;
}
