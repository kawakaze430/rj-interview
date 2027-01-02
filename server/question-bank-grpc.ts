import { z } from "zod";
import { createStudioGrpc } from "../core/shared/studio_grpc";
import { verifyBankRevision } from "../core/r19/r19_resume_grounded_question_bank_adapter";
import { GET } from "../src/app/api/v2/rj_interview/r19-resume-grounded-question-bank/handlers";

const query = z.object({ id: z.uuid(), version: z.number().int().positive() });
const server = createStudioGrpc("/r04.QuestionBank/Check", true, async (call) => {
  const input = query.safeParse(call.input);
  if (!input.success) return { status: 400, body: null };
  const url = new URL("http://localhost/api/v2/rj_interview/r19-resume-grounded-question-bank");
  url.searchParams.set("workspace", call.workspace);
  url.searchParams.set("id", input.data.id);
  const result = await GET(new Request(url, {
    headers: { authorization: call.authorization }, signal: call.signal,
  }));
  if (!result.ok) return { status: result.status, body: null };
  const { data } = await result.json();
  if (data.version !== input.data.version) return { status: 409, body: null };
  if (!verifyBankRevision(data.payload_json) || !data.payload_json.signatureVerified) {
    return { status: 403, body: null };
  }
  return { status: 200, body: {
    id: data.id, version: data.version, digest: data.payload_json.resumeDigestSha256,
    questionCount: data.payload_json.questions.length, verified: true,
  } };
});
server.listen(51055, "127.0.0.1");
