// 프롬프트 2: 코드 블록·README 문장·자기소개서 문장 → 내 근거(번호·태그·인용 단어)
import { callJson, toResponse } from "@/lib/gemini";
import { evidencePrompt } from "@/lib/prompts";
import { EvidenceRequest, EvidenceResponse } from "@/lib/schemas";

export async function POST(req: Request) {
  const body = EvidenceRequest.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ ok: false, error: "input", message: "요청 형식이 올바르지 않습니다." }, { status: 400 });
  const { tagSet, code, readme, essay } = body.data;
  if (!code.length && !readme.length && !essay.length)
    return Response.json({ ok: false, error: "input", message: "레포나 자기소개서 중 하나는 있어야 합니다." }, { status: 400 });
  return toResponse(await callJson(evidencePrompt(tagSet, code, readme, essay), EvidenceResponse));
}
