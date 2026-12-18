// 매출 보충 (12/18): 전체 재무제표 손익계산서에서 이름 목록에 맞는 첫 줄, 같은 기준만 채움, 금융업 제외 규칙. 네트워크 없음.
import { describe, expect, it } from "vitest";
import { exclusion, FIN_GAP, NO_REVENUE, type CompanyFin } from "@/lib/financials";
import type { QuarterFin } from "@/lib/quarterly";
import { applyAnnualFix, applyQ1Fix, pickRevenue, type RevenueFix } from "@/lib/revenue-fix";

describe("pickRevenue", () => {
  it("손익계산서에서 이름 목록에 맞는 첫 줄 (카카오 2017: 영업수익, 코드 GrossProfit)", () => {
    const rows = [
      { sj_div: "BS", account_nm: "매출액", thstrm_amount: "1" },
      { sj_div: "CIS", account_nm: "영업수익", account_id: "ifrs_GrossProfit", thstrm_amount: "1,972,326,479,100" },
      { sj_div: "CIS", account_nm: "매출액", thstrm_amount: "5" },
    ];
    expect(pickRevenue(rows, "CFS")).toMatchObject({ amount: 1972326479100, name: "영업수익", account_id: "ifrs_GrossProfit", first: "영업수익" });
  });
  it("괄호 이름과 띄어쓰기", () => {
    expect(pickRevenue([{ sj_div: "IS", account_nm: "매출과 지분법손익(영업수익)", thstrm_amount: "10" }], "CFS").amount).toBe(10);
    expect(pickRevenue([{ sj_div: "IS", account_nm: "영업수익(매출)", thstrm_amount: "7" }], "OFS").amount).toBe(7);
  });
  it("12/18 추가: 수익(매출액), I. 영업수익 / 매출총이익(영업수익)은 아님", () => {
    expect(pickRevenue([{ sj_div: "IS", account_nm: "수익(매출액)", thstrm_amount: "4" }], "OFS").amount).toBe(4);
    expect(pickRevenue([{ sj_div: "IS", account_nm: "I. 영업수익", thstrm_amount: "6" }], "OFS").amount).toBe(6);
    expect(pickRevenue([{ sj_div: "IS", account_nm: "매출총이익(영업수익)", thstrm_amount: "8" }], "OFS").amount).toBeNull();
  });
  it("목록에 없는 이름만 있으면 찾지 못함 (금융사: 투자손익)", () => {
    expect(pickRevenue([{ sj_div: "IS", account_nm: "투자손익", thstrm_amount: "3" }, { sj_div: "IS", account_nm: "수익", thstrm_amount: "3" }], "CFS")).toMatchObject({ amount: null, first: "투자손익" });
  });
});

const yr = (revenue: number | null, fs: "연결" | "별도" = "연결") => ({ fs, revenue, operatingIncome: 1, netIncome: 1, rcept_no_api: "", filed: "20180330", report_nm: null, rcept_no: null });
describe("채우기", () => {
  const fix: RevenueFix = {
    annual: { a: { "2017": { div: "CFS", amount: 100, name: "영업수익", account_id: null, first: null }, "2018": { div: "OFS", amount: 50, name: "영업수익", account_id: null, first: null } } },
    q1: { a: { "2018": { CFS: { div: "CFS", amount: 30, name: "영업수익", account_id: null, first: null } } } },
  };
  it("사업보고서: 빈 해만, 같은 기준(연결=CFS)만", () => {
    const c = { companyId: "a", name: "a", induty_code: "63", years: { "2016": yr(90), "2017": yr(null), "2018": yr(null) } } as unknown as CompanyFin;
    const f = applyAnnualFix(c, fix);
    expect(f.years["2016"].revenue).toBe(90);
    expect(f.years["2017"]).toMatchObject({ revenue: 100, revenueFrom: "전체 재무제표" });
    expect(f.years["2018"].revenue).toBeNull(); // 저장 기준은 연결인데 보충값은 별도
  });
  it("1분기: 빈 기준만 채우고 누적도", () => {
    const acc = { revenue: null, revenue_add: null, operatingIncome: 1, operatingIncome_add: 1, netIncome: 1, assets: 1, liabilities: 1, equity: 1 };
    const q = { companyId: "a", name: "a", induty_code: "63", reprt: "11013", periods: { "2018": { CFS: acc, OFS: { ...acc, revenue: 9 }, rcept_no_api: "", filed: "20180515", report_nm: null, rcept_no: null } } } as unknown as QuarterFin;
    const p = applyQ1Fix(q, fix).periods["2018"];
    expect(p.CFS).toMatchObject({ revenue: 30, revenue_add: 30 });
    expect(p.OFS!.revenue).toBe(9);
    expect(p.revenueFrom).toBe("전체 재무제표");
  });
});

describe("금융업 제외 (업종 64~66 중 매출 없는 해가 하나라도 있으면)", () => {
  const ys = (...r: (number | null)[]) => Object.fromEntries(r.map((v, i) => [String(2020 + i), { revenue: v }])) as unknown as CompanyFin["years"];
  it("모든 해 없음은 예전 규칙 그대로", () => expect(exclusion({ induty_code: "70", years: ys(null, null) })).toBe(NO_REVENUE));
  it("금융업에서 한 해라도 없으면 제외", () => expect(exclusion({ induty_code: "64992", years: ys(1, null) })).toBe(FIN_GAP));
  it("모든 해에 매출이 있는 지주회사는 유지", () => expect(exclusion({ induty_code: "64992", years: ys(1, 2) })).toBeUndefined());
  it("금융업이 아니면 빈 해가 있어도 유지", () => expect(exclusion({ induty_code: "63", years: ys(1, null) })).toBeUndefined());
});
