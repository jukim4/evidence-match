// 회사 카드 (12/18 화면 정리): 문장 규칙, 작년 1분기 낮음 주의, 업종 비교 회사 목록이 모델의 업종 1분기 중앙값과 같은 회사인지 (실제 데이터)
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { accuracyLine, basisLine, cautionTexts, conclusion, easyFraction, firstFact, pastLine, shortBasisLine, questions, scheduleLine } from "@/lib/card-text";
import type { FeatureRow } from "@/lib/features";
import type { CardQ1 } from "@/lib/features-q1";
import type { CompanyFin } from "@/lib/financials";
import { cardInfo, companyDetail, growthData } from "@/lib/growth";
import type { Step } from "@/lib/tree";

describe("카드 문장", () => {
  it("결론 (큰 글씨): 올해 매출, 업종보다 많이/적게 늘 것 같아요", () => {
    expect(conclusion("up", 2026)).toBe("올해 매출, 업종보다 많이 늘 것 같아요");
    expect(conclusion("down", 2026)).toBe("올해 매출, 업종보다 적게 늘 것 같아요");
    expect(conclusion("down", 2025, false, false)).toBe("2025년 매출, 업종보다 적게 늘 것 같아요"); // 1년 전 기준 예측
    expect(conclusion("unclear", 2026)).toBe("업종과 비슷하게 움직이고 있어요");
    expect(conclusion("unclear", 2026, true)).toBe("판단하기 어려워요"); // 1분기 자료 부족 보류는 그대로
  });
  it("근거 둘째 줄: 쉬운 분수 (성장 쪽 75.6% → 4곳 중 3곳, 비성장 쪽 23.5% → 4곳 중 3곳이 덜 늘었음)", () => {
    expect(easyFraction(0.7565)).toEqual([3, 4]);
    expect(easyFraction(0.5)).toEqual([1, 2]);
    expect(easyFraction(0.34)).toEqual([1, 3]);
    expect(easyFraction(0.87)).toEqual([9, 10]);
    expect(pastLine("up", false, 0.7565)).toBe("과거 같은 판단을 받은 회사 4곳 중 3곳이 실제로 업종보다 더 늘었어요");
    expect(pastLine("down", false, 0.2354)).toBe("과거 같은 판단을 받은 회사 4곳 중 3곳이 실제로 업종보다 덜 늘었어요");
    expect(pastLine("unclear", false, 0.4843)).toBe("과거 같은 판단을 받은 회사 중 업종보다 더 늘었던 곳은 절반쯤이었어요");
    expect(pastLine("unclear", true, 0.4843)).toBeNull();
  });
  it("근거 첫째 줄: 판단 나무 첫 질문의 숫자", () => {
    const st = (feature: Step["feature"], value: number | null): Step => ({ feature, label: feature, value, threshold: 0, left: true, missing: value === null, toward: "down" });
    expect(firstFact(st("est_rel", -0.104153))).toBe("1분기 실적으로 짐작한 올해 1년 매출 증가율이 업종보다 10.4%p 낮아요");
    expect(firstFact(st("est_rel", 0.138))).toBe("1분기 실적으로 짐작한 올해 1년 매출 증가율이 업종보다 13.8%p 높아요");
    // 홈 표와 같은 숫자를 앞에 (까뮤이앤씨: 홈 +90.1%p, 카드 73.9%p)
    expect(firstFact(st("est_rel", 0.738503), 0.900663)).toBe("1분기 매출 증가율이 업종보다 90.1%p 높고, 이걸로 짐작한 올해 1년 매출 증가율은 73.9%p 높아요");
    expect(firstFact(st("est_rel", -0.05), 0.02)).toBe("1분기 매출 증가율이 업종보다 2.0%p 높고, 이걸로 짐작한 올해 1년 매출 증가율은 5.0%p 낮아요");
    expect(firstFact(st("est_rel", null))).toBe("1분기 자료가 부족해 판단하지 않았어요");
  });
  it("기준 시점", () => expect(basisLine(2026, "20260516")).toBe("2026년 1분기 보고서 기준 (5월 16일)"));
  it("다음 갱신·결과 확인 시점과 홈 기준 줄, 바닥 한 줄", () => {
    expect(scheduleLine(2026)).toBe("2027년 3월에 결과 확인, 5월에 새로 예측");
    expect(shortBasisLine(2026)).toBe("2026년 1분기 보고서 기준 · 다음 예측 2027년 5월");
    expect(accuracyLine(0.7356)).toBe("과거 시험에서 약 74% 맞혔어요 · DART 공시 기준, 투자 권유가 아닙니다");
  });
  it("주의 문구는 중요한 순서: 업종 비교 안 맞음 > 숫자 크게 바뀜 > 작년 1분기 낮음 > 작년 영업적자", () => {
    expect(cautionTexts("up", false, { opLoss: true, lowBase: true })).toEqual(["작년 1분기가 평소보다 낮아 올해 증가율이 크게 보일 수 있어요", "매출은 늘 것 같지만, 작년에 영업적자였어요"]);
    expect(cautionTexts("down", false, { opLoss: true, lowBase: false })).toEqual(["작년에 영업적자였어요"]);
    const all = cautionTexts("down", false, { opLoss: true, lowBase: true, bigChange: "down", oddIndustry: { median: 1.257, all: 0.041 } });
    expect(all[0]).toBe("이 업종은 1분기 매출 증가율 중앙값이 125.7%로 전체(4.1%)와 크게 달라, 업종 비교가 맞지 않을 수 있어요");
    expect(all[1]).toBe("1분기 매출이 작년의 절반 아래로 줄었어요. 인수·분할이나 일시적인 요인 때문일 수 있어요");
    expect(cautionTexts("up", false, { opLoss: false, lowBase: false, bigChange: "up" })[0]).toBe("1분기 매출이 작년의 2배 넘게 늘었어요. 인수·분할이나 일시적인 요인 때문일 수 있어요");
  });
  it("판단 나무 질문·답: 기준과 답, 보낸 쪽 (카카오 경로)", () => {
    const st = (feature: Step["feature"], value: number | null, threshold: number, left: boolean, toward: "up" | "down"): Step => ({ feature, label: feature, value, threshold, left, missing: value === null, toward });
    const q = questions([st("est_rel", -0.104153, 0.0001, true, "down"), st("q1_rel", -0.014284, -0.0213, false, "up"), st("q1_share", 0.237668, 0.2464, true, "down")]);
    expect(q[0]).toEqual({ q: "1분기 실적으로 짐작한 올해 1년 매출 증가율이 업종보다 앞섰나요?", a: "아니요 (10.4%p 뒤짐)", toward: "down" });
    expect(q[1]).toEqual({ q: "1분기 매출 증가율이 업종보다 2.1%p 넘게 뒤졌나요?", a: "아니요 (1.4%p 뒤짐)", toward: "up" });
    expect(q[2]).toEqual({ q: "평소 1분기 매출이 1년 매출의 24.6%보다 작은 편인가요?", a: "예 (23.8%)", toward: "down" });
    expect(questions([st("accel", -0.4, -0.2935, true, "down")])[0].q).toBe("1분기 매출 증가율이 작년 연간 증가율보다 29.3%p 넘게 낮았나요?");
    expect(questions([st("q1_rel", null, 0.0267, true, "down")])[0].a).toBe("자료 없음");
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
    expect(cardInfo(a, row, [a], { a: q(100, 100, 79, 100) }).cautions).toMatchObject({ opLoss: true, lowBase: true });
    expect(cardInfo(a, row, [a], { a: q(100, 100, 81, 100) }).cautions.lowBase).toBe(false);
  });
  it("1분기 2배 이상·절반 이하면 숫자 크게 바뀜, 업종 중앙값이 전체와 50%p 넘게 다르면 업종 비교 주의", () => {
    const f = (g: number) => ({ year: 2025, features: { q1_g: g } }) as unknown as FeatureRow;
    const a = co("a", "51", 10);
    const one = { a: q(100, 100, 100, 110) };
    expect(cardInfo(a, f(1), [a], one).cautions.bigChange).toBe("up");
    expect(cardInfo(a, f(0.99), [a], one).cautions.bigChange).toBeNull();
    expect(cardInfo(a, f(-0.5), [a], one).cautions.bigChange).toBe("down");
    // 업종 66 다섯 곳 +120%, 다른 업종 여섯 곳 +4% → 전체 중앙값 +4%, 업종 66은 116%p 차이
    const fin = ["a", "b", "c", "d", "e"].map((id) => co(id, "66", 10));
    const oth = ["f", "g", "h", "i", "j", "k"].map((id) => co(id, "20", 10));
    const card = Object.fromEntries([...fin.map((c) => [c.companyId, q(100, 100, 100, 220)]), ...oth.map((c) => [c.companyId, q(100, 100, 100, 104)])]);
    const k = cardInfo(fin[0], row, [...fin, ...oth], card).cautions.oddIndustry!;
    expect(k.median).toBeCloseTo(1.2, 6);
    expect(k.all).toBeCloseTo(0.04, 6);
    expect(cardInfo(oth[0], row, [...fin, ...oth], card).cautions.oddIndustry).toBeNull();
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
  }, 60_000);
});

describe.skipIf(!ready)("홈 신호 목록 (실제 데이터)", () => {
  it("그 칸·최근 기준연도·주의 없음 후보 중 화면의 업종과 차이(1분기 증가율 − 업종 중앙값) 순 상위 5곳과 같다", () => {
    const d = growthData();
    for (const band of ["up", "down"] as const) {
      const eligible = d.companies
        .filter((s) => s.status === "ok" && s.band === band && !s.held && s.year === d.latestYear)
        .map((s) => ({ s, x: companyDetail(s.companyId)! }))
        .filter(({ x }) => { const k = x.card!.cautions; return !k.opLoss && !k.lowBase && !k.bigChange && !k.oddIndustry; })
        .map(({ s, x }) => {
          const f = x.rows.find((r) => r.year === s.year)!.features;
          return { id: s.companyId, est: f.q1_g != null && f.ind_q1_med != null ? f.q1_g - f.ind_q1_med : null };
        })
        .filter((e) => e.est !== null)
        .sort((a, b) => (band === "up" ? b.est! - a.est! : a.est! - b.est!));
      for (const x of d.signals[band]) expect(x.diff).toBeCloseTo(x.q1_g! - x.ind_q1_med!, 12);
      expect(d.signals[band].map((x) => x.companyId)).toEqual(eligible.slice(0, 5).map((e) => e.id));
      expect(d.signals[band]).toHaveLength(5);
    }
    expect(d.basis).toEqual({ year: d.latestYear! + 1, predictAt: "20260516" });
  }, 60_000);

  it("홈 표의 업종과 차이와 카드 첫 근거의 1분기 숫자가 같다 (12/18 까뮤이앤씨 +90.1%p vs 73.9%p)", () => {
    const d = growthData();
    for (const x of [...d.signals.up, ...d.signals.down]) {
      const c = companyDetail(x.companyId)!;
      const f = c.rows.find((r) => r.year === c.year)!.features;
      expect(f.q1_rel).toBeCloseTo(x.diff, 5);
      const line = firstFact(c.prediction!.path[0], f.q1_rel ?? null)!;
      if (c.prediction!.path[0].feature === "est_rel") expect(line).toContain(`업종보다 ${(Math.abs(x.diff) * 100).toFixed(1)}%p`);
    }
    const kamu = d.signals.up.find((x) => x.name.includes("까뮤"))!;
    const c = companyDetail(kamu.companyId)!;
    expect(firstFact(c.prediction!.path[0], c.rows.find((r) => r.year === c.year)!.features.q1_rel ?? null)).toBe(
      "1분기 매출 증가율이 업종보다 90.1%p 높고, 이걸로 짐작한 올해 1년 매출 증가율은 73.9%p 높아요",
    );
  }, 60_000);
});
