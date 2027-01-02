# Question bank verification gRPC

Run `npx tsx server/question-bank-grpc.ts` with the same server credentials as Next.js. The service listens on loopback port 51055. Terminate TLS at the trusted ingress. Use the contract in `server/question-bank.proto` with `authorization: Bearer …` and `x-workspace-id` metadata. Each BytesValue contains one UTF-8 JSON object, up to 1 MiB uncompressed.

Send the stored bank id and positive version. Check verifies the stored signed revision and returns only a digest, count and revision metadata. Set RJ_R19_PUBLIC_KEY_PEM to the trusted PEM. The issuer signs canonical JSON containing the lowercase resumeDigestSha256 and claims. A missing signature, altered claims or invalid audit chain cannot pass.
