// 프롬프트 4: 회사 사업 정리. AI는 번호만 고르고, 코드가 번호를 확인해 원문 문장을 돌려준다.
import { callJson, toResponse } from "@/lib/gemini";
import { selectForOverview, validateOverview } from "@/lib/overview";
import { poolDoc, poolIndex } from "@/lib/pool";
import { overviewPrompt } from "@/lib/prompts";
import { OverviewRequest, OverviewResponse } from "@/lib/schemas";
import type { Sentence } from "@/lib/types";

export async function POST(req: Request) {
  const body = OverviewRequest.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ ok: false, error: "input", message: "요청 형식이 올바르지 않습니다." }, { status: 400 });
  let name: string;
  let sent: Sentence[];
  let total: number;
  if ("companyId" in body.data) {
    const id = body.data.companyId;
    if (!(await poolIndex()).some((e) => e.companyId === id))
      return Response.json({ ok: false, error: "not_found", message: "후보 풀에 없는 회사입니다." }, { status: 404 });
    const doc = await poolDoc(id);
    name = doc.name;
    sent = selectForOverview(doc.sentences);
    total = doc.sentences.length;
  } else {
    name = body.data.name;
    sent = body.data.sentences;
    total = body.data.total;
  }
  const r = await callJson(overviewPrompt(name, sent), OverviewResponse);
  if (!r.ok) return toResponse(r);
  return Response.json({ ok: true, data: validateOverview(r.data, sent, total) });
}
