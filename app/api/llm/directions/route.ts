// 프롬프트 1: 회사 자료 묶음 1개 → 회사 방향(번호·유형·태그)
import { callJson, toResponse } from "@/lib/gemini";
import { directionsPrompt } from "@/lib/prompts";
import { DirectionsRequest, DirectionsResponse } from "@/lib/schemas";

export async function POST(req: Request) {
  const body = DirectionsRequest.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ ok: false, error: "input", message: "요청 형식이 올바르지 않습니다." }, { status: 400 });
  return toResponse(await callJson(directionsPrompt(body.data.tagSet, body.data.sentences), DirectionsResponse));
}
