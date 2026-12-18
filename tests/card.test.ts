// 회사 카드 (12/18 화면 정리): 문장 규칙, 작년 1분기 낮음 주의, 업종 비교 회사 목록이 모델의 업종 1분기 중앙값과 같은 회사인지 (실제 데이터)
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { accuracyLine, basisLine, cautionTexts, conclusion, homeBasisLine, rateLine, reasons, scheduleLine } from "@/lib/card-text";
import type { FeatureRow } from "@/lib/features";
import type { CardQ1 } from "@/lib/features-q1";
import type { CompanyFin } from "@/lib/financials";
import { cardInfo, companyDetail, growthData } from "@/lib/growth";
import type { Step } from "@/lib/tree";

describe("카드 문장", () => {
  it("결론은 그해 연간 매출로 말한다", () => {
    expect(conclusion("up", 2026)).toBe("2026년 연간 매출이 업종보다 더 늘 가능성이 높아요");
    expect(conclusion("down", 2026)).toBe("2026년 연간 매출이 업종보다 덜 늘 가능성이 높아요");
    expect(conclusion("unclear", 2026)).toBe("업종과 비슷하게 움직이고 있어요");
    expect(conclusion("unclear", 2026, true)).toBe("판단하기 어려워요"); // 1분기 자료 부족 보류는 그대로
  });
  it("과거 비율은 10곳 중 약 N곳 (성장 쪽 75.1%, 비성장 쪽 22.6% → 8곳)", () => {
    expect(rateLine("up", false, 0.7514)).toContain("10곳 중 약 8곳");
    expect(rateLine("down", false, 0.2263)).toContain("10곳 중 약 8곳");
    expect(rateLine("unclear", false, 0.461)).toBe("1분기 매출 증가율이 업종 중앙값과 가까워, 올해 업종보다 더 늘지 덜 늘지는 반반이었어요");
    expect(rateLine("unclear", false, 0.461, 0.1)).toContain("업종 중앙값과 가까워"); // 10%p까지는 가깝다
    expect(rateLine("unclear", false, 0.461, -0.12)).toBe("1분기 매출은 업종과 차이가 있지만, 평소 계절 패턴을 감안한 올해 연간 추정치는 업종과 비슷해 더 늘지 덜 늘지는 반반이었어요");
    expect(rateLine("unclear", true, 0.461, 0.3)).toBe("1분기 자료가 부족해 판단하지 않았어요");
    expect(rateLine("unclear", true, 0.461)).toBe("1분기 자료가 부족해 판단하지 않았어요");
  });
  it("기준 시점", () => expect(basisLine(2026, "20260516")).toBe("2026년 1분기 보고서 기준 (5월 16일)"));
  it("다음 갱신·결과 확인 시점과 홈 기준 줄, 바닥 한 줄", () => {
    expect(scheduleLine(2026)).toBe("다음 갱신 2027년 5월 · 실제 결과 확인 2027년 3월(2026년 사업보고서)");
    expect(homeBasisLine(2026, "20260516")).toBe("기준: 2026년 1분기 보고서(5월 16일) · 다음 갱신 2027년 5월 · 실제 결과 확인 2027년 3월(2026년 사업보고서)");
    expect(accuracyLine(0.7356)).toBe("과거 시험에서 약 74% 맞혔어요");
  });
  it("주의 문구: 적자 문장은 성장 쪽에서만 '매출은 늘 가능성이 높지만'", () => {
    expect(cautionTexts("up", false, { opLoss: true, lowBase: true })).toEqual(["매출은 늘 가능성이 높지만, 작년에 영업적자였어요", "작년 1분기가 평소보다 낮아 올해 증가율이 크게 보일 수 있어요"]);
    expect(cautionTexts("down", false, { opLoss: true, lowBase: false })).toEqual(["작년에 영업적자였어요"]);
  });
  it("이유: 같은 특징이 두 번이면 한 문장, 기준값은 말하지 않는다", () => {
    const st = (feature: Step["feature"], value: number, threshold: number): Step => ({ feature, label: feature, value, threshold, left: value <= threshold, missing: false });
    const f = { q1_g: 0.341781, q1_rel: 0.312661, est_rel: 0.138086 } as unknown as FeatureRow["features"];
    const r = reasons([st("est_rel", 0.138086, 0.00048), st("q1_rel", 0.312661, 0.048), st("est_rel", 0.138086, 0.1188)], f, 2026);
    expect(r).toHaveLength(2);
    expect(r[0]).toContain("13.8%p 높아요");
    expect(r[1]).toBe("2026년 1분기 매출이 1년 전보다 34.2% 늘었어요. 같은 업종 중앙값보다 31.3%p 높아요.");
    expect(r.join(" ")).not.toMatch(/0\.0|11\.9|4\.8|기준/);
  });
});

describe("작년 1분기 낮음 주의 (그 전 2년 평균보다 20% 이상 낮음)", () => {
  const co = (id: string, ind: string, rev: number): CompanyFin =>
    ({ companyId: id, name: id, induty_code: ind, years: { "2025": { revenue: rev, operatingIncome: -1, netIncome: 1, fs: "연결", filed: "20260318", rcept_no: "", rcept_no_api: "" } } }) as unknown as CompanyFin;
  const q = (r23: number, r24: number, r25: number, r26: number): CardQ1 => ({
    q1: Object.fromEntries([[2023, r23], [2024, r24], [2025, r25], [2026, r26]].map(([y, r]) => [String(y), { CFS: r, OFS: null, filed: `${y}0515`, rcept_no: null }])),
    q1g: { "2025": r26 / r25 - 1 },
    q3: {},
  });
  const row = { year: 2025 } as FeatureRow;
  it("79 < 0.8 × 100 이면 주의, 81이면 아님. 적자도 표시", () => {
    const a = co("a", "51", 10);
    expect(cardInfo(a, row, [a], { a: q(100, 100, 79, 100) }).cautions).toEqual({ opLoss: true, lowBase: true });
    expect(cardInfo(a, row, [a], { a: q(100, 100, 81, 100) }).cautions.lowBase).toBe(false);
  });
  it("같은 업종 5곳 미만이면 전체 중앙값이고 회사 목록은 비운다", () => {
    const cs = ["a", "b", "c", "d"].map((id) => co(id, "51", 10)).concat(["e", "f"].map((id) => co(id, "20", 10)));
    const card = Object.fromEntries(cs.map((c) => [c.companyId, q(100, 100, 100, 110)]));
    const p = cardInfo(cs[0], row, cs, card).peers;
    expect(p.scope).toBe("전체");
    expect(p.n).toBe(6);
    expect(p.list).toEqual([]);
  });
});

const ROOT = join(__dirname, "..");
const ready = existsSync(join(ROOT, "data", "card-q1.json")) && existsSync(join(ROOT, "data", "features-q1.json"));
describe.skipIf(!ready)("업종 비교 회사 = 모델의 업종 1분기 중앙값에 들어간 회사 (실제 데이터)", () => {
  it("예측한 모든 회사에서 목록으로 다시 계산한 중앙값이 특징 ind_q1_med와 같다", () => {
    const rows = (JSON.parse(readFileSync(join(ROOT, "data", "features-q1.json"), "utf-8")) as { rows: FeatureRow[] }).rows;
    const latest = new Map<string, FeatureRow>();
    for (const r of rows) if (!latest.has(r.companyId) || latest.get(r.companyId)!.year < r.year) latest.set(r.companyId, r);
    const ok = growthData().companies.filter((s) => s.status === "ok");
    let checked = 0;
    for (const s of ok) {
      const d = companyDetail(s.companyId)!;
      const f = latest.get(s.companyId)!.features;
      expect(d.card).not.toBeNull();
      if (f.ind_q1_med === null || f.ind_q1_med === undefined) continue;
      expect(d.card!.peers.median).toBeCloseTo(f.ind_q1_med, 5);
      if (d.card!.peers.scope === "업종") expect(d.card!.peers.list.length).toBe(d.card!.peers.n);
      checked++;
    }
    expect(checked).toBeGreaterThan(600);
  });
});

describe.skipIf(!ready)("홈 신호 목록 (실제 데이터)", () => {
  it("그 칸·최근 기준연도·주의 없음·계절성 보정 업종 대비 증가율 순 상위 5곳과 같다", () => {
    const d = growthData();
    for (const band of ["up", "down"] as const) {
      const eligible = d.companies
        .filter((s) => s.status === "ok" && s.band === band && !s.held && s.year === d.latestYear)
        .map((s) => ({ s, x: companyDetail(s.companyId)! }))
        .filter(({ x }) => !x.card!.cautions.opLoss && !x.card!.cautions.lowBase)
        .map(({ s, x }) => ({ id: s.companyId, est: x.rows.find((r) => r.year === s.year)!.features.est_rel ?? null }))
        .filter((e) => e.est !== null)
        .sort((a, b) => (band === "up" ? b.est! - a.est! : a.est! - b.est!));
      expect(d.signals[band].map((x) => x.companyId)).toEqual(eligible.slice(0, 5).map((e) => e.id));
      expect(d.signals[band]).toHaveLength(5);
    }
    expect(d.basis).toEqual({ year: d.latestYear! + 1, predictAt: "20260516" });
  }, 60_000);
});
