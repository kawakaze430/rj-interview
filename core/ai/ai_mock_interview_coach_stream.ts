import { DomainError } from "../shared/production_kernel";
import type { MockCoachExecutionResult } from "./ai_mock_interview_coach_service";

/** Start work after opening the SSE response. Client cancellation stops delivery,
 * not a database write that may already be in flight. */
export function streamMockCoachCreation(
  create: () => Promise<MockCoachExecutionResult>,
): Response {
  const encoder = new TextEncoder();
  let canceled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      function send(event: "progress" | "completed" | "error", data: unknown) {
        if (!canceled) {
          controller.enqueue(
            encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
          );
        }
      }

      send("progress", { stage: "accepted", percent: 0 });
      void Promise.resolve()
        .then(create)
        .then((result) => {
          send("completed", result);
        })
        .catch((err: unknown) => {
          const clientError =
            err instanceof DomainError && err.status >= 400 && err.status < 500;
          const retryAfterSeconds =
            clientError && err.status === 429 ? err.details?.retryAfterSeconds : undefined;
          send("error", {
            status: clientError ? err.status : 500,
            error: {
              code: clientError ? err.code : "INTERNAL_ERROR",
              message: clientError ? err.message : "Could not create the interview session.",
              ...(typeof retryAfterSeconds === "number" ? { retryAfterSeconds } : {}),
            },
          });
        })
        .finally(() => {
          if (!canceled) controller.close();
        });
    },
    cancel() {
      canceled = true;
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
