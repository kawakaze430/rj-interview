# Rubric scoring gRPC

Run `npx tsx server/rubric-grpc.ts` with the same server credentials as Next.js. The service listens on loopback port 51052. Terminate TLS at the trusted ingress. Use the contract in `server/rubric.proto` with `authorization: Bearer …` and `x-workspace-id` metadata. Each BytesValue contains one UTF-8 JSON object, up to 1 MiB uncompressed.

Send a unique key and an evaluation matching the REST create schema. To score a persisted answer, include a coach object with id, version and zero-based checkpoint index. Only the original actor can read that answer. Its content supersedes any client-supplied text. Replies carry committed evaluations in request order. Retry with the original key. Streams accept up to 256 messages and apply backpressure per response.
