// 프롬프트 3 v3: 회사 1곳의 맞는 점 후보(최대 20건)를 한 번에 → 항목마다 이유 2문장 이내 또는 weak
// 12/15 한도 대책 B: 예전에는 맞는 점 1건당 1번 불렀다.
import { callJson, toResponse } from "@/lib/gemini";
import { validateReasons } from "@/lib/judge";
import { reasonsPrompt } from "@/lib/prompts";
import { ReasonBatchResponse, ReasonRequest } from "@/lib/schemas";

export async function POST(req: Request) {
  const body = ReasonRequest.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ ok: false, error: "input", message: "요청 형식이 올바르지 않습니다." }, { status: 400 });
  const r = await callJson(reasonsPrompt(body.data.job, body.data.pairs), ReasonBatchResponse);
  if (!r.ok) return toResponse(r);
  return Response.json({ ok: true, data: validateReasons(r.data.items, body.data.pairs.length) });
}
