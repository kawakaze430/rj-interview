import { WebSocketServer, WebSocket } from "ws";
import { boardChannel } from "../core/coding/board-channel";
import { GET, PATCH } from "../src/app/api/v2/rj_interview/coding-whiteboard-system-design-sim/handlers";

const server = new WebSocketServer({
  host: "127.0.0.1", port: 51053, path: "/r04/board", maxPayload: 512 * 1024,
  perMessageDeflate: false,
});
const channels = new Map<WebSocket, { key: string; sync(): void }>();
server.on("connection", (socket) => {
  if (server.clients.size > 256) { socket.close(1013); return; }
  const channel = boardChannel({ GET, PATCH });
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
  const send = async (response: Response) => {
    if ([401, 403, 404].includes(response.status)) { socket.close(1008); return; }
    if (socket.bufferedAmount > 1024 * 1024) { socket.close(1013); return; }
    const body = response.ok ? (await response.json()).data : undefined;
    const frame = { schemaVersion: 1, status: response.status, snapshot: body };
    if (socket.readyState === WebSocket.OPEN) socket.send(Buffer.from(JSON.stringify(frame)));
  };
  // Refresh only through the authenticated reader, including after a conflict.
  const sync = () => queue(async () => send(await channel.read()));
  socket.on("message", (data, binary) => {
    if (!binary || !Buffer.isBuffer(data)) { socket.close(1003); return; }
    queue(async () => {
      const response = await channel.receive(data);
      await send(response);
      if (!channel.key || socket.readyState !== WebSocket.OPEN) return;
      if (!channels.has(socket)) {
        clearTimeout(timeout);
        channels.set(socket, { key: channel.key, sync });
        return;
      }
      if (response.status === 409) sync();
      if (response.ok && JSON.parse(data.toString()).type === "delta") {
        for (const [peer, entry] of channels) {
          if (peer !== socket && entry.key === channel.key) entry.sync();
        }
      }
    });
  });
});
