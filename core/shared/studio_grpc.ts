import { createServer, type ServerHttp2Stream } from "node:http2";
import { once } from "node:events";
import { TextDecoder } from "node:util";

const maxBytes = 1024 * 1024;
const utf8 = new TextDecoder("utf-8", { fatal: true });

// Standard uncompressed gRPC frames containing google.protobuf.BytesValue.
// Decode the single length-delimited field without retaining prior requests.
export function encodeMessage(value: unknown) {
  const body = Buffer.from(JSON.stringify(value));
  if (body.length > maxBytes) throw new RangeError("message too large");
  const prefix = [10];
  let length = body.length;
  for (; length >= 128; length >>>= 7) prefix.push((length & 127) | 128);
  prefix.push(length);
  const frame = Buffer.allocUnsafe(5 + prefix.length + body.length);
  frame[0] = 0;
  frame.writeUInt32BE(prefix.length + body.length, 1);
  frame.set(prefix, 5);
  body.copy(frame, 5 + prefix.length);
  return frame;
}

function decodeValue(value: Buffer): unknown {
  if (value[0] !== 10) throw new SyntaxError("bad envelope");
  let size = 0;
  for (let i = 1; i <= 3 && i < value.length; i++) {
    size += (value[i] & 127) * 2 ** (7 * (i - 1));
    if (value[i] < 128) {
      if (size > maxBytes || size !== value.length - i - 1) break;
      return JSON.parse(utf8.decode(value.subarray(i + 1)));
    }
  }
  throw new SyntaxError("invalid field size");
}

export async function* messages(source: AsyncIterable<Uint8Array>) {
  const header = Buffer.alloc(5);
  let frame: Buffer | undefined;
  let written = 0;
  for await (const chunk of source) {
    for (let offset = 0; offset < chunk.length;) {
      const target = frame ?? header;
      const count = Math.min(chunk.length - offset, target.length - written);
      target.set(chunk.subarray(offset, offset + count), written);
      written += count;
      offset += count;
      if (written !== target.length) continue;
      written = 0;
      if (frame) {
        yield decodeValue(frame);
        frame = undefined;
      } else {
        const size = header.readUInt32BE(1);
        if (header[0] !== 0 || size < 3 || size > maxBytes + 4) throw new RangeError("invalid frame");
        frame = Buffer.allocUnsafe(size);
      }
    }
  }
  if (frame || written) throw new SyntaxError("incomplete frame");
}

export interface StudioCall {
  workspace: string;
  authorization: string;
  signal: AbortSignal;
  input: unknown;
}
type Operation = (call: StudioCall) => Promise<{ status: number; body: unknown }>;
const grpcCode = (status: number) => {
  if (status >= 200 && status < 300) return 0;
  switch (status) {
    case 401: return 16;
    case 403: return 7;
    case 404: return 5;
    case 409: return 10;
    case 429: return 8;
    default: return status >= 500 ? 14 : 3;
  }
};

export function createStudioGrpc(path: string, unary: boolean, run: Operation) {
  const server = createServer({ settings: { maxConcurrentStreams: 32 } });
  let active = 0;
  server.on("stream", (stream: ServerHttp2Stream, headers) => {
    const controller = new AbortController();
    let code = 13;
    stream.on("error", () => controller.abort());
    stream.once("close", () => controller.abort());
    stream.setTimeout(30_000, () => stream.close());
    stream.respond({ ":status": 200, "content-type": "application/grpc", "cache-control": "no-store" },
      { waitForTrailers: true });
    stream.once("wantTrailers", () => {
      if (!stream.destroyed) stream.sendTrailers({ "grpc-status": String(code) });
    });
    const serve = async () => {
      const authorization = headers.authorization;
      const workspace = headers["x-workspace-id"];
      if (headers[":method"] !== "POST" || headers[":path"] !== path ||
          !/^application\/grpc(?:\+proto)?(?:;|$)/.test(headers["content-type"] ?? "")) return 12;
      if (typeof authorization !== "string" || !/^Bearer [^,\s]+$/.test(authorization)) return 16;
      if (typeof workspace !== "string" || !/^[\w-]{1,128}$/.test(workspace)) return 3;
      if (active >= 64) return 8;
      active++;
      try {
        // Read the next frame only when the previous response has drained.
        let pending: unknown;
        let count = 0;
        const execute = async (input: unknown) => {
          const result = await run({ input, authorization, workspace, signal: controller.signal });
          const status = grpcCode(result.status);
          if (status !== 0 || stream.destroyed) return status;
          if (!stream.write(encodeMessage(result.body))) {
            await once(stream, "drain", { signal: controller.signal });
          }
          return 0;
        };
        for await (const input of messages(stream.iterator({ destroyOnReturn: false }))) {
          if (++count > 256) return 8;
          if (unary) {
            if (count > 1) return 3;
            pending = input;
          } else {
            const status = await execute(input);
            if (status) return status;
          }
        }
        if (count === 0) return 3;
        return unary ? await execute(pending) : 0;
      } finally {
        active--;
      }
    };
    void serve().then((status) => { code = status; }, (err) => {
      code = err instanceof RangeError ? 8 : err instanceof SyntaxError ? 3 : 13;
    }).finally(() => {
      if (!stream.destroyed) stream.end();
    });
  });
  return server;
}
