// 연도별 매출 증가율 그래프의 빈 해와 이유 (12/18): 규칙, 문장 묶기, 실제 데이터 상태와 일치하는지
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GAP, gapLines, gapReason, type GapReason } from "@/lib/chart-gaps";
import { q1AsOf } from "@/lib/features-q1";
import type { CompanyFin } from "@/lib/financials";
import { companyDetail, growthData } from "@/lib/growth";

type Y = Partial<CompanyFin["years"][string]>;
const co = (years: Record<number, Y>): CompanyFin => ({
  companyId: "x",
  name: "x",
  induty_code: "26",
  years: Object.fromEntries(
    Object.entries(years).map(([y, v]) => [y, { fs: "연결", revenue: 100, operatingIncome: 1, netIncome: 1, rcept_no_api: "", filed: `${Number(y) + 1}0320`, report_nm: null, rcept_no: null, ...v }]),
  ) as CompanyFin["years"],
});

describe("빈 해 이유 규칙", () => {
  it("값이 있으면 이유 없음", () => expect(gapReason(co({ 2020: {}, 2021: {} }), 2021, 0.1)).toBeNull());
  it("첫해 전 = 상장·분할 전, 중간에 빠진 해 = 숫자를 받지 못함", () => {
    const c = co({ 2018: {}, 2020: {}, 2021: {} });
    expect(gapReason(c, 2017, null)).toBe(GAP.before);
    expect(gapReason(c, 2019, null)).toBe(GAP.noNumbers);
  });
  it("최초 제출일 모름 / 예측 시점 뒤 제출 / 매출 줄 없음", () => {
    expect(gapReason(co({ 2020: {}, 2021: { filed: null } }), 2021, null)).toBe(GAP.noFiled);
    expect(gapReason(co({ 2020: {}, 2021: { filed: "20220601" } }), 2021, null)).toBe(GAP.late);
    expect(gapReason(co({ 2020: {}, 2021: { revenue: null } }), 2021, null)).toBe(GAP.noRevenue);
  });
  it("전년 문제: 전년 보고서 없음·매출 없음·0 이하는 전년 매출 없음, 전년 제출일 모름은 따로", () => {
    expect(gapReason(co({ 2021: {} }), 2021, null)).toBe(GAP.noPrev);
    expect(gapReason(co({ 2020: { revenue: null }, 2021: {} }), 2021, null)).toBe(GAP.noPrev);
    expect(gapReason(co({ 2020: { revenue: 0 }, 2021: {} }), 2021, null)).toBe(GAP.noPrev);
    expect(gapReason(co({ 2020: { filed: null }, 2021: {} }), 2021, null)).toBe(GAP.prevNoFiled);
  });
  it("문장: 연속된 해는 묶고 이유별로 한 줄, 빈 해가 없으면 없음", () => {
    expect(gapLines([])).toEqual([]);
    expect(
      gapLines([2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023].map((year): { year: number; reason: GapReason } => ({ year, reason: GAP.before })).concat([{ year: 2024, reason: GAP.noPrev }])),
    ).toEqual(["2016~2023년은 선이 없어요: 상장·분할 전이라 자료가 없어요", "2024년은 선이 없어요: 전년 매출이 없어 증가율을 계산할 수 없어요"]);
    expect(gapLines([2017, 2018, 2021].map((year) => ({ year, reason: GAP.noNumbers })))).toEqual(["2017~2018, 2021년은 선이 없어요: 공시 자료에서 그해 숫자를 받지 못했어요"]);
  });
});

const hasData = existsSync("data/features-q1.json") && existsSync("data/model/tree-q1x.json");
describe.skipIf(!hasData)("빈 해 이유가 실제 데이터 상태와 맞는지 (전체 회사)", () => {
  it(
    "점이 빈 해마다 이유가 있고, 이유가 실제 자료(사업보고서 숫자·제출일·특징 행)와 맞는다",
    () => {
      const ok = growthData().companies.filter((s) => s.status === "ok");
      let checked = 0;
      for (const s of ok) {
        const d = companyDetail(s.companyId)!;
        const ch = d.chart!;
        const yr = new Map(d.years.map((y) => [y.year, y]));
        const row = new Map(d.rows.map((r) => [r.year, r]));
        const first = Math.min(...yr.keys());
        // 점이 있는 해 = 특징 행의 g1, 점이 빈 해는 모두 이유가 하나씩
        ch.years.forEach((t, i) => expect(ch.company[i]).toBe(row.get(t)?.g1 ?? null));
        expect(ch.gaps.map((g) => g.year)).toEqual(ch.years.filter((_, i) => ch.company[i] === null));
        for (const { year: t, reason } of ch.gaps) {
          const y = yr.get(t);
          const p = yr.get(t - 1);
          const ctx = `${d.name} ${t} ${reason}`;
          // 행이 없는 이유(그해 자체 문제)와 행은 있는데 g1만 빈 이유(전년 문제)가 특징 행과 맞아야 한다
          const rowless = [GAP.before, GAP.noNumbers, GAP.noFiled, GAP.late] as string[];
          expect(row.has(t), ctx).toBe(!rowless.includes(reason));
          if (reason === GAP.before) expect(!y && t < first, ctx).toBe(true);
          if (reason === GAP.noNumbers) expect(!y && t > first, ctx).toBe(true);
          if (reason === GAP.noFiled) expect(y?.filed, ctx).toBeNull();
          if (reason === GAP.late) expect((y?.filed ?? "") > q1AsOf(t), ctx).toBe(true);
          if (reason === GAP.noRevenue) expect(y?.revenue, ctx).toBeNull();
          if (reason === GAP.prevNoFiled) expect(p && p.filed === null, ctx).toBe(true);
          if (reason === GAP.noPrev) expect(!p || p.revenue === null || p.revenue <= 0 || (p.filed ?? "") > q1AsOf(t), ctx).toBe(true);
          expect(reason, ctx).not.toBe(GAP.other); // 12/18 점검: 모든 빈 해가 구체적인 이유로 분류됨
          checked++;
        }
        expect(ch.lines).toEqual(gapLines(ch.gaps));
      }
      expect(checked).toBeGreaterThan(500);
      const sk = ok.find((s) => s.name === "SK이터닉스(주)")!;
      expect(companyDetail(sk.companyId)!.chart!.lines).toEqual([
        "2016~2023년은 선이 없어요: 상장·분할 전이라 자료가 없어요",
        "2024년은 선이 없어요: 전년 매출이 없어 증가율을 계산할 수 없어요",
      ]);
    },
    120_000,
  );
});
