// 매출 보충 (12/18 사용자 결정, B안). 다중회사 주요계정(fnlttMultiAcnt) 응답에 매출 행이 없던 회사·연도만
// 전체 재무제표(fnlttSinglAcntAll)를 받아, 손익계산서에서 아래 이름에 맞는 첫 줄을 매출로 쓴다.
// 원인: 회사가 "영업수익" 등에 매출 표준 코드가 아닌 코드(예: 매출총이익 GrossProfit, 표준 코드 미사용)를 붙이면 주요계정 API가 매출을 빼고 준다 (예: 카카오 2017~2022).
// 받은 값은 data/revenue-fix.json에 남기고, 재무(data/financials)·1분기(data/quarterly/11013) 파일을 쓸 때마다 같은 규칙으로 덮는다.
import type { CompanyFin } from "./financials";
import type { QuarterFin } from "./quarterly";

export const REVENUE_NAMES = ["영업수익", "매출액", "매출", "영업수익(매출)", "매출과지분법손익(영업수익)", "영업수익(매출액)", "매출액(영업수익)", "수익(매출액)", "I. 영업수익"]; // 뒤 둘은 12/18 사용자 추가 ("매출총이익(영업수익)"은 넣지 않음)
export const FIX_SOURCE = "전체 재무제표";

export type AllRow = { sj_div?: string; account_nm: string; account_id?: string; thstrm_amount?: string };
/** 받은 결과 하나. amount가 null이면 이름 목록에 맞는 줄을 찾지 못함 (first = 손익계산서 첫 줄 이름, 기록용) */
export type FixEntry = { div: "CFS" | "OFS"; amount: number | null; name: string | null; account_id: string | null; first: string | null };
export type RevenueFix = {
  annual: Record<string, Record<string, FixEntry>>; // companyId → 사업연도
  q1: Record<string, Record<string, Partial<Record<"CFS" | "OFS", FixEntry>>>>; // companyId → 연도 → 기준
};

const clean = (s: string) => s.replace(/\s/g, "");
const NAMES = new Set(REVENUE_NAMES.map(clean));
const amountOf = (s?: string) => {
  const t = (s || "").replace(/[,\s]/g, "");
  return /^-?\d+$/.test(t) ? Number(t) : null;
};

/** 손익계산서(IS 또는 포괄손익계산서 CIS)에서 이름 목록에 맞는 첫 줄 */
export function pickRevenue(rows: AllRow[], div: "CFS" | "OFS"): FixEntry {
  const is = rows.filter((r) => r.sj_div === "IS" || r.sj_div === "CIS");
  for (const r of is) {
    if (!NAMES.has(clean(r.account_nm))) continue;
    const a = amountOf(r.thstrm_amount);
    if (a === null) continue;
    return { div, amount: a, name: r.account_nm, account_id: r.account_id || null, first: is[0]?.account_nm || null };
  }
  return { div, amount: null, name: null, account_id: null, first: is[0]?.account_nm || null };
}

/** 사업보고서: 매출이 비어 있고 같은 기준(연결=CFS, 별도=OFS)의 보충값이 있으면 채운다 */
export function applyAnnualFix(c: CompanyFin, fix: RevenueFix | null): CompanyFin {
  const f = fix?.annual[c.companyId];
  if (!f) return c;
  let changed = false;
  const years: CompanyFin["years"] = {};
  for (const [y, v] of Object.entries(c.years)) {
    const e = f[y];
    if (v.revenue === null && e && e.amount !== null && e.div === (v.fs === "연결" ? "CFS" : "OFS")) {
      years[y] = { ...v, revenue: e.amount, revenueFrom: FIX_SOURCE };
      changed = true;
    } else years[y] = v;
  }
  return changed ? { ...c, years } : c;
}

/** 1분기 보고서: 기준(CFS/OFS)마다 매출이 비어 있으면 채운다 (1분기는 누적과 같아 비어 있으면 누적도 채움) */
export function applyQ1Fix(q: QuarterFin, fix: RevenueFix | null): QuarterFin {
  const f = fix?.q1[q.companyId];
  if (!f) return q;
  let changed = false;
  const periods: QuarterFin["periods"] = {};
  for (const [y, p] of Object.entries(q.periods)) {
    const np = { ...p };
    for (const div of ["CFS", "OFS"] as const) {
      const a = p[div];
      const e = f[y]?.[div];
      if (a && a.revenue === null && e && e.amount !== null) {
        np[div] = { ...a, revenue: e.amount, revenue_add: a.revenue_add ?? e.amount };
        np.revenueFrom = FIX_SOURCE;
        changed = true;
      }
    }
    periods[y] = np;
  }
  return changed ? { ...q, periods } : q;
}
