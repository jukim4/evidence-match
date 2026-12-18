// 회사 카드: 재무 추이, 업종 중앙값 비교, 예측과 판단 경로. 저장된 파일만 읽는다.
import { companyDetail } from "@/lib/growth";

export async function GET(req: Request) {
  const id = (new URL(req.url).searchParams.get("id") || "").trim();
  if (!/^[\w-]{1,40}$/.test(id)) return Response.json({ ok: false, error: "input", message: "회사 번호가 올바르지 않습니다." }, { status: 400 });
  try {
    const d = companyDetail(id);
    if (!d) return Response.json({ ok: false, error: "not_found", message: "후보 풀에 없는 회사입니다." }, { status: 404 });
    return Response.json({ ok: true, data: d });
  } catch (e) {
    return Response.json({ ok: false, error: "data", message: e instanceof Error ? e.message : "데이터를 읽지 못했습니다." }, { status: 500 });
  }
}
