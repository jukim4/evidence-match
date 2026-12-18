// 화면 데이터: 트리 규칙으로 예측·판단 경로, 예외(2년 미만, 제외, 4월 1일 이후), 없는 회사 검색. 네트워크 없음.
import { describe, expect, it } from "vitest";
import type { FeatureRow } from "@/lib/features";
import { NO_REVENUE, type CompanyFin } from "@/lib/financials";
import { summarize } from "@/lib/growth";
import { searchByName } from "@/lib/search";
import { bandOf, predict, type Tree } from "@/lib/tree";

const metrics = { n: 0, positive_rate: null, accuracy: 0, precision: 0, recall: 0, f1: 0, predicted_positive: 0 };
// 0: rel_g1 <= 0 ? 1 : 2 / 1: margin <= 0.05 (값 없으면 오른쪽) ? 3 : 4
const tree: Tree = {
  plan: "B",
  depth: 2,
  min_samples_leaf: 20,
  features: ["rel_g1", "margin"],
  labels: { rel_g1: "업종 중앙값 대비 매출 증가율", margin: "영업이익률" },
  train_years: [2018],
  valid_years: [2022],
  test_years: [2023, 2024],
  nodes: [
    { id: 0, samples: 100, ratio: 0.5, feature: "rel_g1", threshold: 0, left: 1, right: 2, missing_left: true },
    { id: 1, samples: 60, ratio: 0.4, feature: "margin", threshold: 0.05, left: 3, right: 4, missing_left: false },
    { id: 2, samples: 40, ratio: 0.7, companies: 25 },
    { id: 3, samples: 30, ratio: 0.2, companies: 20 },
    { id: 4, samples: 30, ratio: 0.6, companies: 18 },
  ],
  test: metrics,
  baseline_test: metrics,
  sklearn: "1.10.0",
  hash: "",
};

describe("트리 규칙 예측", () => {
  it("값 <= 기준이면 왼쪽, 잎 비율 > 0.5면 성장, 경로를 남긴다", () => {
    const p = predict(tree, { rel_g1: -0.1, margin: 0.08 });
    expect(p).toMatchObject({ growth: true, ratio: 0.6, samples: 30, companies: 18, leaf: 4 });
    expect(p.path.map((s) => [s.feature, s.left, s.missing])).toEqual([
      ["rel_g1", true, false],
      ["margin", false, false],
    ]);
    expect(predict(tree, { rel_g1: 0.2, margin: 0 })).toMatchObject({ growth: true, leaf: 2 });
    expect(predict(tree, { rel_g1: -0.1, margin: 0.05 })).toMatchObject({ growth: false, leaf: 3 }); // 같으면 왼쪽
  });
  it("값이 없으면 학습 때 정해진 쪽(missing_left)으로 간다", () => {
    const p = predict(tree, { rel_g1: null, margin: null });
    expect(p.leaf).toBe(4);
    expect(p.path.every((s) => s.missing)).toBe(true);
  });
  it("잎 비율이 정확히 0.5면 비성장 (scikit-learn predict와 같음)", () => {
    const t = { ...tree, nodes: [{ id: 0, samples: 10, ratio: 0.5 }] };
    expect(predict(t, {}).growth).toBe(false);
  });
});

const y = (revenue: number | null, filed = "20250310") => ({ fs: "연결" as const, revenue, operatingIncome: 5, netIncome: 1, rcept_no_api: "", filed, report_nm: null, rcept_no: null });
const co = (years: CompanyFin["years"], excluded?: string): CompanyFin => ({ companyId: "dart-00000001", name: "시험회사", induty_code: "26110", years, ...(excluded ? { excluded } : {}) });
const row = (year: number): FeatureRow => ({
  companyId: "dart-00000001",
  name: "시험회사",
  industry: "26",
  year,
  asOf: `${year + 1}0401`,
  filed: `${year + 1}0310`,
  sourceMax: `${year + 1}0310`,
  fs: "연결",
  features: { g1: 0.1, g1_prev: null, g3: null, margin: 0.08, margin_chg: 0, profit: 1, rel_g1: 0.05 },
  median: { scope: "업종", value: 0.05, n: 10 },
  g1_next: null,
  median_next: null,
  label: null,
});

describe("화면 세 칸", () => {
  it("60% 이상 성장 쪽, 40~60% 판단 어려움, 40% 미만 비성장 쪽 (경계 60%는 성장 쪽, 40%는 판단 어려움)", () => {
    expect([0.7209, 0.6, 0.5999, 0.5, 0.4, 0.3999, 0.25].map(bandOf)).toEqual(["up", "up", "unclear", "unclear", "unclear", "down", "down"]);
  });
});

describe("예외: 예측하지 않는 회사", () => {
  it("재무 자료가 2년 미만이면 예측하지 않고 안내한다", () => {
    const s = summarize(co({ 2025: y(100, "20260310") }), [], tree);
    expect(s.summary.status).toBe("short");
    expect(s.summary.reason).toMatch(/2년 미만/);
    expect(s.prediction).toBeNull();
  });
  it("매출액 계정이 없는 회사(금융업)는 제외 안내", () => {
    const s = summarize(co({ 2024: y(null), 2025: y(null) }, NO_REVENUE), [], tree);
    expect(s.summary).toMatchObject({ status: "excluded", growth: null });
    expect(s.summary.reason).toContain(NO_REVENUE);
  });
  it("예측 시점까지 낸 보고서가 없으면(특징 행 없음) 예측하지 않는다", () => {
    expect(summarize(co({ 2024: y(90), 2025: y(100) }), [], tree).summary.status).toBe("nodata");
  });
  it("가장 최근 특징 행으로 예측하고 기준 연도·제출일을 남긴다", () => {
    const s = summarize(co({ 2023: y(80), 2024: y(90), 2025: y(100) }), [row(2024), row(2025)], tree);
    expect(s.summary).toMatchObject({ status: "ok", year: 2025, filed: "20260310", growth: true, ratio: 0.7, band: "up", operatingProfit: true, netProfit: true });
    expect(s.prediction?.path).toHaveLength(1);
  });
  it("모델이 없으면 숫자만 보이고 예측은 하지 않는다", () => {
    expect(summarize(co({ 2024: y(90), 2025: y(100) }), [row(2025)], null).summary.status).toBe("nomodel");
  });
});

describe("회사 검색", () => {
  const items = [{ name: "가상전자 A" }, { name: "가상화학 B" }];
  it("공백·대소문자를 무시하고 이름 일부로 찾는다", () => {
    expect(searchByName(items, "전자a")).toEqual([{ name: "가상전자 A" }]);
  });
  it("없는 회사는 빈 목록 (화면이 '해당하는 회사가 없습니다'를 보여 줌), 빈 입력도 빈 목록", () => {
    expect(searchByName(items, "없는회사")).toEqual([]);
    expect(searchByName(items, "  ")).toEqual([]);
  });
});

describe("1분기 모드: 1분기·계절성 값이 없어 결측 방향으로 판단되면 예측하지 않음 (12/18)", () => {
  // 0: est_rel <= 0 ? 1 : 2 (값 없으면 왼쪽) / 1: g1 <= 0 (값 없으면 오른쪽) ? 3 : 4
  const q1tree: Tree = {
    ...tree,
    features: ["est_rel", "g1"],
    labels: { est_rel: "계절성 보정 연간 매출의 업종 대비 증가율", g1: "매출 증가율(1년)" },
    nodes: [
      { id: 0, samples: 100, ratio: 0.5, feature: "est_rel", threshold: 0, left: 1, right: 2, missing_left: true },
      { id: 1, samples: 60, ratio: 0.3, feature: "g1", threshold: 0, left: 3, right: 4, missing_left: false },
      { id: 2, samples: 40, ratio: 0.8, companies: 25 },
      { id: 3, samples: 30, ratio: 0.2, companies: 20 },
      { id: 4, samples: 30, ratio: 0.35, companies: 18 },
    ],
  };
  const qrow = (est_rel: number | null, g1: number | null = 0.1): FeatureRow => ({ ...row(2025), features: { ...row(2025).features, g1, est_rel } });
  it("계절성 값이 없어 결측 방향으로 가면 held, 판단 어려움, 성장 여부·비율 없음", () => {
    const p = predict(q1tree, { est_rel: null, g1: 0.1 });
    expect(p.held).toBe(true);
    const s = summarize(co({ 2024: y(90), 2025: y(100) }), [qrow(null)], q1tree, "q1");
    expect(s.summary).toMatchObject({ status: "ok", held: true, band: "unclear", growth: null, ratio: null });
    expect(s.prediction?.leaf).toBe(4); // 경로는 그대로 남긴다 (화면에 참고로 보임)
  });
  it("값이 있으면 그대로 예측, 연간 특징(g1)이 없어 결측 방향으로 간 것은 보류하지 않는다", () => {
    expect(summarize(co({ 2024: y(90), 2025: y(100) }), [qrow(0.2)], q1tree, "q1").summary).toMatchObject({ held: false, band: "up", growth: true, ratio: 0.8 });
    expect(predict(q1tree, { est_rel: -0.1, g1: null }).held).toBe(false);
  });
  it("예측 시점 안내는 모드에 맞는 문구", () => {
    expect(summarize(co({ 2024: y(90), 2025: y(100) }), [], q1tree, "q1").summary.reason).toContain("1분기 보고서 법정 제출 기한의 다음 날");
  });
});
