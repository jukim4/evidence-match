// 화면에 넘길 데이터 (12/15 Must 5·6). 서버에서만 쓴다 (파일을 읽음).
// 실제 데이터 (12/18 사용자 결정: 1분기+계절성 모델로 전환):
//   data/financials/*.json + data/features-q1.json + data/model/tree-q1x.json (+ data/model/model-eval-q1x.json, data/model/rolling-q1x-bands.json: 화면이 읽는 앱 데이터라 tests/results/가 아닌 data/model/에 둔다)
//   (12/18 외부 검토 후 사용자 결정) 화면 예측은 시험한 모델(2018~2022 학습)로 → 화면 예측과 화면 성적이 같은 모델.
//   서비스용(tree-q1x-serve.json, ~2024 학습)은 파일만 보관한다.
//   예측 시점 = t+1년 1분기 보고서 법정 기한 다음 날. 성적 줄 비교용으로 data/model/tree.json(연간만)·tree-q1.json(1분기)의 시험 정확도도 읽는다.
// 실제 데이터가 아직 없으면 data/mock/의 가짜 데이터 (npm run mock으로 만든 같은 형식) → 화면에 "가짜 데이터" 표시.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { withApiFiled, type CompanyFin } from "./financials";
import { AS_OF_TEXT, industry2, type AnyFeature, type FeatureRow, type Mode } from "./features";
import { dayAfter } from "./quarterly";
import { bandOf, predict, type Band, type Metrics, type Prediction, type Significance, type Tree } from "./tree";

const ROOT = process.cwd();
export const MIN_YEARS = 2;

export type { Mode };
/** 같은 시험 세트(2023~2024)에서 잰 비교 대상 (화면 시험 성적 표) */
export type Compared = { name: string; test: Metrics; significance: Significance | null };
export type BandActual = Record<"성장 쪽" | "판단 어려움" | "비성장 쪽", { rows: number; actual_growth_rate: number | null }>;

export type ModelInfo = {
  mode: Mode;
  plan: string;
  depth: number;
  features: AnyFeature[];
  labels: Record<string, string>;
  train_years: number[];
  valid_years: number[];
  test_years: number[];
  test: Metrics;
  baseline_test: Metrics;
  significance: Significance | null;
  test_by_year: Record<string, Metrics> | null;
  // 1분기 모드만: 성적 줄 "연간만 → 1분기 → 1분기+계절성", 같은 시험 세트의 비교 대상, 세 칸(화면 규칙)별 실제 성장 비율
  history: { name: string; accuracy: number; n: number; note?: string }[] | null;
  band_rates: BandActual | null; // 롤링 검증(2019~2022)에서 세 칸별 실제 성장 비율 (화면 세 칸 옆에 표시)
  compared: Compared[] | null;
  bands_actual: BandActual | null;
  held_test_rows: number | null;
  confident: ConfidentVsRule | null; // 확신 칸 정확도 vs 같은 범위 단순 규칙 (ml/confidence_q1x.py)
};
export type ConfidentVsRule = {
  rows: number;
  coverage: number;
  model_accuracy: number;
  rule_accuracy: number;
  accuracy_diff: number;
  bootstrap_ci95: { low: number; high: number; resamples: number; seed: number };
};

export type Status = "ok" | "excluded" | "short" | "nodata" | "nomodel";

export type Summary = {
  companyId: string;
  name: string;
  induty_code: string;
  industry: string;
  status: Status;
  reason: string | null; // 예측하지 않는 이유 (status가 ok가 아닐 때)
  year: number | null; // 기준 사업연도 t
  filed: string | null; // t년 사업보고서 최초 제출일
  growth: boolean | null; // 잎 비율 > 0.5 (시험 성적 계산 기준)
  ratio: number | null;
  band: Band | null; // 화면 세 칸 (held면 판단 어려움)
  held: boolean; // 1분기·계절성 값이 없어 결측 방향으로 판단됨 → 예측하지 않고 판단 어려움
  operatingProfit: boolean | null; // t년 영업이익 > 0
  netProfit: boolean | null; // t년 당기순이익 > 0
  g1: number | null;
};

export type Detail = Summary & {
  years: { year: number; revenue: number | null; operatingIncome: number | null; netIncome: number | null; fs: string; filed: string | null; filedFrom: string | null; rcept_no: string | null; rcept_no_api: string }[];
  rows: { year: number; asOf: string; predictAt: string; filed: string; g1: number | null; median: FeatureRow["median"]; features: FeatureRow["features"] }[];
  prediction: Prediction | null;
  latestYear: number | null; // 전체 데이터의 가장 최근 기준 사업연도 (이 회사가 그보다 옛 기준이면 알림)
};

export type GrowthData = { mock: boolean; mode: Mode; model: ModelInfo | null; latestYear: number | null; companies: Summary[] };

type EvalQ1x = {
  test?: {
    tree: Metrics;
    q1_rule: Metrics;
    q1_tree_1215: Metrics;
    baseline: Metrics;
    significance_vs_q1_rule: Significance;
    significance_vs_q1_tree_1215: Significance;
    significance_vs_baseline: Significance;
    by_year: Record<string, Metrics>;
    bands_actual_screen: BandActual;
    hold_missing: { rows: number };
    confident_vs_rule?: ConfidentVsRule;
  };
  test_by_year?: Record<string, Metrics>;
};
type Source = {
  mock: boolean;
  mode: Mode;
  companies: CompanyFin[];
  rows: FeatureRow[];
  tree: Tree | null;
  evalReport: EvalQ1x | null;
  annualTree: Tree | null;
  q1Tree: Tree | null;
  rollingBands: { bands: BandActual } | null;
};

const readJson = <T>(p: string): T | null => (existsSync(p) ? (JSON.parse(readFileSync(p, "utf-8")) as T) : null);

function paths() {
  const real = existsSync(join(ROOT, "data", "features-q1.json"));
  const model = join(ROOT, "data", "model");
  return real
    ? { mock: false, mode: "q1" as Mode, features: join(ROOT, "data", "features-q1.json"), tree: join(model, "tree-q1x.json"), evalReport: join(model, "model-eval-q1x.json"), fin: join(ROOT, "data", "financials"), annualTree: join(model, "tree.json"), q1Tree: join(model, "tree-q1.json"), rollingBands: join(model, "rolling-q1x-bands.json") }
    : { mock: true, mode: "annual" as Mode, features: join(ROOT, "data", "mock", "features.json"), tree: join(ROOT, "data", "mock", "tree.json"), evalReport: join(ROOT, "data", "mock", "model-eval.json"), fin: join(ROOT, "data", "mock", "financials.json"), annualTree: "", q1Tree: "", rollingBands: "" };
}

let cache: { key: string; src: Source; summaries: Map<string, Summary>; byId: Map<string, CompanyFin>; rowsById: Map<string, FeatureRow[]> } | null = null;

const mtime = (p: string) => (existsSync(p) ? statSync(p).mtimeMs : 0);

function load() {
  const p = paths();
  const key = [p.features, p.tree, p.evalReport, p.fin, p.annualTree, p.q1Tree, p.rollingBands].map(mtime).join(":") + (p.mock ? ":mock" : "");
  if (cache && cache.key === key) return cache;
  const features = readJson<{ rows: FeatureRow[] }>(p.features);
  if (!features) throw new Error("데이터가 없습니다: npm run mock(가짜 데이터) 또는 npm run build-financials를 실행하세요.");
  let companies: CompanyFin[];
  if (p.mock) companies = readJson<CompanyFin[]>(p.fin) || [];
  else
    companies = existsSync(p.fin)
      ? readdirSync(p.fin)
          .filter((f) => /^dart-\d{8}\.json$/.test(f))
          .map((f) => JSON.parse(readFileSync(join(p.fin, f), "utf-8")) as CompanyFin)
      : [];
  const src: Source = {
    mock: p.mock,
    mode: p.mode,
    companies,
    rows: features.rows,
    tree: readJson<Tree>(p.tree),
    evalReport: readJson(p.evalReport),
    annualTree: p.annualTree ? readJson<Tree>(p.annualTree) : null,
    q1Tree: p.q1Tree ? readJson<Tree>(p.q1Tree) : null,
    rollingBands: p.rollingBands ? readJson(p.rollingBands) : null,
  };
  const rowsById = new Map<string, FeatureRow[]>();
  for (const r of src.rows) rowsById.set(r.companyId, [...(rowsById.get(r.companyId) || []), r]);
  companies = companies.map(withApiFiled); // build-features와 같은 공시일 (주요계정 접수일 대체 포함)
  const byId = new Map(companies.map((c) => [c.companyId, c]));
  const summaries = new Map(companies.map((c) => [c.companyId, summarize(c, rowsById.get(c.companyId) || [], src.tree, src.mode).summary]));
  cache = { key, src, summaries, byId, rowsById };
  return cache;
}

/** 한 회사의 예측과 예외 (화면·테스트 공통) */
export function summarize(c: CompanyFin, rows: FeatureRow[], tree: Tree | null, mode: Mode = "annual"): { summary: Summary; prediction: Prediction | null; row: FeatureRow | null } {
  const base = { companyId: c.companyId, name: c.name, induty_code: c.induty_code, industry: industry2(c.induty_code) };
  const empty = { year: null, filed: null, growth: null, ratio: null, band: null, held: false, operatingProfit: null, netProfit: null, g1: null };
  const revenueYears = Object.values(c.years).filter((y) => y.revenue !== null).length;
  if (c.excluded) return { summary: { ...base, ...empty, status: "excluded", reason: `${c.excluded}이라 매출 성장을 예측하지 않습니다.` }, prediction: null, row: null };
  if (revenueYears < MIN_YEARS)
    return { summary: { ...base, ...empty, status: "short", reason: `재무 자료가 ${revenueYears}년뿐이라(2년 미만) 매출 증가율을 계산할 수 없어 예측하지 않습니다.` }, prediction: null, row: null };
  const row = [...rows].sort((a, b) => b.year - a.year)[0] || null;
  if (!row) return { summary: { ...base, ...empty, status: "nodata", reason: `예측 시점(${AS_OF_TEXT[mode]})까지 제출한 사업보고서가 없어 예측하지 않습니다.` }, prediction: null, row: null };
  const y = c.years[String(row.year)];
  const known = {
    year: row.year,
    filed: row.filed,
    operatingProfit: y && y.operatingIncome !== null ? y.operatingIncome > 0 : null,
    netProfit: row.features.profit === null ? null : row.features.profit === 1,
    g1: row.features.g1,
  };
  if (!tree) return { summary: { ...base, ...known, growth: null, ratio: null, band: null, held: false, status: "nomodel", reason: "학습한 모델이 아직 없습니다." }, prediction: null, row };
  const prediction = predict(tree, row.features);
  if (prediction.held)
    // 1분기·계절성 값이 없어 결측 방향으로 판단됨: 예측하지 않고 판단 어려움 (12/18 사용자 결정)
    return { summary: { ...base, ...known, growth: null, ratio: null, band: "unclear", held: true, status: "ok", reason: null }, prediction, row };
  return { summary: { ...base, ...known, growth: prediction.growth, ratio: prediction.ratio, band: bandOf(prediction.ratio), held: false, status: "ok", reason: null }, prediction, row };
}

function modelInfo(src: Source): ModelInfo | null {
  const t = src.tree;
  if (!t) return null;
  const e = src.evalReport?.test;
  const q1 = src.mode === "q1" && e;
  return {
    mode: src.mode,
    plan: t.plan,
    depth: t.depth,
    features: t.features,
    labels: t.labels,
    train_years: t.train_years,
    valid_years: t.valid_years,
    test_years: t.test_years,
    test: t.test,
    baseline_test: t.baseline_test,
    significance: t.significance || null,
    test_by_year: (q1 ? e.by_year : src.evalReport?.test_by_year) || null,
    history: q1
      ? [
          ...(src.annualTree
            ? [{ name: "연간만", accuracy: src.annualTree.test.accuracy, n: src.annualTree.test.n, note: `예측 시점이 다음 해 4월 1일(또는 법정 제출 기한)이고 시험 ${src.annualTree.test.n.toLocaleString()}행이라, 나머지(1분기 기한 다음 날, ${t.test.n.toLocaleString()}행)와 조건이 다릅니다.` }]
            : []),
          ...(src.q1Tree ? [{ name: "1분기", accuracy: src.q1Tree.test.accuracy, n: src.q1Tree.test.n }] : []),
          { name: "1분기+추가 특징(계절성·성장 가속도 등)", accuracy: t.test.accuracy, n: t.test.n },
        ]
      : null,
    compared: q1
      ? [
          { name: "1분기 모델(12/15)", test: e.q1_tree_1215, significance: e.significance_vs_q1_tree_1215 },
          { name: "1분기 단순 규칙: 1분기 매출이 업종 대비 성장했으면 성장", test: e.q1_rule, significance: e.significance_vs_q1_rule },
          { name: "기준선: 올해 업종 대비 성장했으면 내년도 성장", test: e.baseline, significance: e.significance_vs_baseline },
        ]
      : null,
    bands_actual: q1 ? e.bands_actual_screen : null,
    band_rates: (q1 && src.rollingBands?.bands) || null,
    held_test_rows: q1 ? e.hold_missing.rows : null,
    confident: (q1 && e.confident_vs_rule) || null,
  };
}

const latestOf = (rows: FeatureRow[]) => rows.reduce<number | null>((m, r) => (m === null || r.year > m ? r.year : m), null);

export function growthData(): GrowthData {
  const c = load();
  return {
    mock: c.src.mock,
    mode: c.src.mode,
    model: modelInfo(c.src),
    latestYear: latestOf(c.src.rows),
    companies: [...c.summaries.values()].sort((a, b) => a.name.localeCompare(b.name, "ko")),
  };
}

export function companyDetail(id: string): Detail | null {
  const c = load();
  const co = c.byId.get(id);
  if (!co) return null;
  const rows = c.rowsById.get(id) || [];
  const { summary, prediction } = summarize(co, rows, c.src.tree, c.src.mode);
  return {
    ...summary,
    prediction,
    latestYear: latestOf(c.src.rows),
    years: Object.entries(co.years)
      .map(([y, v]) => ({ year: Number(y), revenue: v.revenue, operatingIncome: v.operatingIncome, netIncome: v.netIncome, fs: v.fs, filed: v.filed, filedFrom: v.filedFrom || null, rcept_no: v.rcept_no, rcept_no_api: v.rcept_no_api }))
      .sort((a, b) => a.year - b.year),
    rows: rows
      .map((r) => ({ year: r.year, asOf: r.asOf, predictAt: c.src.mode === "q1" ? dayAfter(r.asOf) : r.asOf, filed: r.filed, g1: r.features.g1, median: r.median, features: r.features }))
      .sort((a, b) => a.year - b.year),
  };
}
