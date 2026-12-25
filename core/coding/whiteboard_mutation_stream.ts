type Frame = { event: string; data: unknown };
type Emit = (frame: Frame) => void;

/** Accept old clients, but never silently interpret an explicit unknown protocol. */
export function isWhiteboardSchemaV1(input: unknown): boolean {
  if (!input || typeof input !== "object" || Array.isArray(input)) return true;
  const value = input as Record<string, unknown>;
  return !Object.hasOwn(value, "schemaVersion") || value.schemaVersion === 1;
}

export function streamWhiteboardMutation(
  start: Frame,
  mutate: (emit: Emit) => Promise<void>,
  encodeError: (error: unknown) => Promise<unknown>,
): Response {
  const encoder = new TextEncoder();
  let canceled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const emit: Emit = ({ event, data }) => {
        if (!canceled) controller.enqueue(encoder.encode(
          `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
        ));
      };
      emit(start);
      // Start state is visible immediately; do not close on client disconnect until
      // the mutation has settled. Disconnect cancels frames, not database writes.
      void (async () => {
        try {
          await mutate(emit);
        } catch (error) {
          if (!canceled) {
            let data: unknown;
            try { data = await encodeError(error); } catch {
              data = { error: { code: "INTERNAL_ERROR", message: "Whiteboard mutation failed." } };
            }
            emit({ event: "error", data });
          }
        } finally {
          if (!canceled) controller.close();
        }
      })();
    },
    cancel() { canceled = true; },
  });
  return new Response(body, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
