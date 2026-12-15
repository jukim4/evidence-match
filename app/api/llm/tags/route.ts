// 프롬프트 0: 희망 직무 → 태그 목록
import { callJson, toResponse } from "@/lib/gemini";
import { tagsPrompt } from "@/lib/prompts";
import { TagsRequest, TagsResponse } from "@/lib/schemas";

export async function POST(req: Request) {
  const body = TagsRequest.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ ok: false, error: "input", message: "희망 직무를 1~200자로 적어 주세요." }, { status: 400 });
  return toResponse(await callJson(tagsPrompt(body.data.job), TagsResponse));
}
