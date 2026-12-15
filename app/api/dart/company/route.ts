// DART 실시간 조회: 고유번호 → 최신 정기보고서 → "사업의 내용" 전처리 결과
// 후보 풀 회사는 저장본을 돌려준다 (?id=dart-xxxxxxxx).
import { buildCompanyDoc, DartError } from "@/lib/dart";
import { poolDocWithRag, poolIndex } from "@/lib/pool";

export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const id = sp.get("id") || "";
  if (id) {
    if ((await poolIndex()).some((e) => e.companyId === id)) return Response.json({ ok: true, data: await poolDocWithRag(id) });
    return Response.json({ ok: false, error: "not_found", message: "후보 풀에 없는 회사입니다." }, { status: 404 });
  }
  const corp = sp.get("corp_code") || "";
  if (!/^\d{8}$/.test(corp)) return Response.json({ ok: false, error: "input", message: "고유번호가 올바르지 않습니다." }, { status: 400 });
  try {
    return Response.json({ ok: true, data: await buildCompanyDoc(corp) });
  } catch (e) {
    const err = e instanceof DartError ? e : new DartError("900");
    const status = err.code === "013" || err.code === "014" || err.code === "no_section" ? 422 : 502;
    return Response.json({ ok: false, error: err.code, message: err.message }, { status });
  }
}
