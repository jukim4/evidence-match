// 회사 이름 검색: 후보 풀에서 먼저 찾고, 없으면 DART 고유번호 목록에서 찾는다.
import { corpList, DartError, findCorp } from "@/lib/dart";
import { poolIndex } from "@/lib/pool";

export async function GET(req: Request) {
  const q = (new URL(req.url).searchParams.get("q") || "").trim().slice(0, 40);
  if (!q) return Response.json({ ok: false, error: "input", message: "회사 이름을 입력하세요." }, { status: 400 });
  const pool = (await poolIndex()).filter((e) => e.name.toLowerCase().includes(q.toLowerCase())).slice(0, 20);
  if (pool.length)
    return Response.json({
      ok: true,
      data: {
        source: "pool",
        items: pool.map((e) => ({ companyId: e.companyId, name: e.name, type: e.type, region: e.region ?? null, scale: e.scale, induty_code: e.induty_code, report_nm: e.report_nm })),
      },
    });
  try {
    const items = findCorp(await corpList(), q);
    if (!items.length) return Response.json({ ok: false, error: "not_found", message: "DART에서 찾지 못함: 회사 이름을 다시 확인해 주세요." }, { status: 404 });
    return Response.json({ ok: true, data: { source: "dart", items } });
  } catch (e) {
    const err = e instanceof DartError ? e : new DartError("900");
    return Response.json({ ok: false, error: err.code, message: err.message }, { status: 502 });
  }
}
