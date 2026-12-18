// 화면에 넘길 데이터 (12/15 Must 5·6). 서버에서만 쓴다 (파일을 읽음).
// 실제 데이터 (12/18 사용자 결정: 1분기+계절성 모델로 전환):
//   data/financials/*.json + data/features-q1.json + data/model/tree-q1x.json (+ data/model/model-eval-q1x.json, data/model/rolling-q1x-bands.json: 화면이 읽는 앱 데이터라 tests/results/가 아닌 data/model/에 둔다)
//   (12/18 외부 검토 후 사용자 결정) 화면 예측은 시험한 모델(2018~2022 학습)로 → 화면 예측과 화면 성적이 같은 모델.
//   서비스용(tree-q1x-serve.json, ~2024 학습)은 파일만 보관한다.
//   예측 시점 = t+1년 1분기 보고서 법정 기한 다음 날. 성적 줄 비교용으로 data/model/tree.json(연간만)·tree-q1.json(1분기)의 시험 정확도도 읽는다.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { withApiFiled, type CompanyFin } from "./financials";
import { AS_OF_TEXT, industry2, median, MIN_INDUSTRY, type AnyFeature, type FeatureRow } from "./features";
import { buildAxes, type AxisKey, type CompanyAxes, type Level } from "./axes";
import { q1AsOf, type CardQ1 } from "./features-q1";
import { dayAfter } from "./quarterly";
import { bandOf, predict, type Band, type Metrics, type Prediction, type Significance, type Tree } from "./tree";
import { fsLines, gapLines, gapReason, type GapReason } from "./chart-gaps";

const ROOT = process.cwd();
export const MIN_YEARS = 2;

/** 같은 시험 세트(2023~2024)에서 잰 비교 대상 (화면 시험 성적 표) */
export type Compared = { name: string; test: Metrics; significance: Significance | null };
export type BandActual = Record<"성장 쪽" | "판단 어려움" | "비성장 쪽", { rows: number; actual_growth_rate: number | null }>;

export type ModelInfo = {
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
  rolling_mean: number | null; // 설정 모델의 롤링 검증 평균 정확도
  revision: { rolling_before: number; rolling_after: number; test_before: number; test_after: number; n_before: number; n_after: number } | null; // 매출 계정 수정 전후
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
  axes: Record<AxisKey, Level | null> | null; // 다섯 축의 상·중·하 (거르기용, 예측 아님, lib/axes.ts)
};

/** 회사 카드 표시용 (12/18 화면 정리). 숫자·모델 계산은 바꾸지 않고, 예측 시점 창(1분기 기한까지 최초 제출) 안의 값만 보인다 */
export type CardInfo = {
  // 최근 1분기 매출 (t-2 ~ t+1). div = 1분기 매출 증가율과 같은 기준(두 해 모두 연결이면 연결, 아니면 별도), 없으면 사업보고서 기준
  q1: { div: "연결" | "별도"; years: { year: number; revenue: number | null; filed: string | null; rcept_no: string | null }[] };
  q3: { year: number; filed: string | null; rcept_no: string | null } | null; // t년 3분기 보고서 (직전 4분기 증가율 재료)
  // t+1년 1분기 업종 중앙값(ind_q1_med)에 들어간 회사. scope 전체면 list는 비운다 (같은 업종 5곳 미만)
  peers: { scope: "업종" | "전체"; n: number; median: number | null; list: { companyId: string; name: string; q1g: number; revenue: number | null }[] };
  // 주의 (12/18): 작년 영업적자, 작년 1분기 낮음, 1분기 매출 2배 이상(up)·절반 이하(down), 업종 1분기 중앙값이 전체와 50%p 넘게 다름
  cautions: { opLoss: boolean; lowBase: boolean; bigChange: "up" | "down" | null; oddIndustry: { median: number; all: number } | null };
};

/** 연도별 매출 증가율 그래프 (12/18): 자료 첫해~가장 최근 기준연도, 빈 해와 이유 (lib/chart-gaps.ts) */
export type GrowthChart = { years: number[]; company: (number | null)[]; fsChanged: boolean[]; median: (number | null)[]; medianScope: "업종" | "전체" | null; gaps: { year: number; reason: GapReason }[]; lines: string[] };

export type Detail = Summary & {
  chart: GrowthChart | null;
  years: { year: number; revenue: number | null; operatingIncome: number | null; netIncome: number | null; fs: string; filed: string | null; filedFrom: string | null; rcept_no: string | null; rcept_no_api: string }[];
  rows: { year: number; asOf: string; predictAt: string; filed: string; g1: number | null; median: FeatureRow["median"]; features: FeatureRow["features"] }[];
  prediction: Prediction | null;
  latestYear: number | null; // 전체 데이터의 가장 최근 기준 사업연도 (이 회사가 그보다 옛 기준이면 알림)
  card: CardInfo | null;
  fiveAxes: CompanyAxes | null; // "다섯 가지로 본 이 회사" (예측 시점의 현재 순위, 예측 아님)
};

/** 홈 목록 한 줄 (12/18): 업종보다 더/덜 늘 신호가 강한 회사 */
export type Signal = {
  companyId: string;
  name: string;
  induty_code: string;
  q1_g: number | null; // 1분기 매출 증가율
  ind_q1_med: number | null; // 그 업종 1분기 증가율 중앙값 (5곳 미만이면 전체)
  est_rel: number | null; // 계절성 보정 업종 대비 증가율
  diff: number; // 화면의 "업종과 차이" = q1_g − ind_q1_med (12/18 사용자 결정: 고르는 기준)
  margin: Level | null; // 수익성 축
  marginScope: "업종" | "전체" | null;
};
export type GrowthData = {
  model: ModelInfo | null;
  latestYear: number | null;
  companies: Summary[];
  basis: { year: number; predictAt: string } | null; // 가장 최근 예측 시점 (year = 예측 대상 연도 t+1)
  signals: { up: Signal[]; down: Signal[] };
};

/** 홈 목록 규칙: 그 칸(보류 제외)·가장 최근 기준연도·주의 문구(작년 1분기 낮음, 작년 영업적자, 숫자 크게 바뀜, 업종 중앙값 튐) 없음, 계절성 보정 업종 대비 증가율 순 (더 늘: 큰 순, 덜 늘: 작은 순) */
export const SIGNAL_N = 5;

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
  test_use?: string;
  chosen?: { valid_mean: number };
  // 12/18 매출 계정 수정 후 재평가(설정 변경 없음)의 수정 전 성적
  before_fix?: { accuracy: number; n: number; rolling_valid_mean: number; rolling_valid_mean_after: number } | null;
};
type Source = {
  companies: CompanyFin[];
  rows: FeatureRow[];
  tree: Tree | null;
  evalReport: EvalQ1x | null;
  annualTree: Tree | null;
  q1Tree: Tree | null;
  rollingBands: { bands: BandActual } | null;
  card: Record<string, CardQ1>;
};

// 읽는 파일은 next.config.ts의 outputFileTracingIncludes에 직접 적어 두었으므로, 이 파일의 fs 호출은 자동 추적에서 뺀다
// (/*turbopackIgnore: true*/: 빼지 않으면 경로를 좁히지 못해 프로젝트 폴더 전체가 서버 함수에 들어간다).
const readJson = <T>(p: string): T | null => (existsSync(/*turbopackIgnore: true*/ p) ? (JSON.parse(readFileSync(/*turbopackIgnore: true*/ p, "utf-8")) as T) : null);

function paths() {
  const model = join(ROOT, "data", "model");
  return {
    features: join(ROOT, "data", "features-q1.json"),
    tree: join(model, "tree-q1x.json"),
    evalReport: join(model, "model-eval-q1x.json"),
    fin: join(ROOT, "data", "financials"),
    annualTree: join(model, "tree.json"),
    q1Tree: join(model, "tree-q1.json"),
    rollingBands: join(model, "rolling-q1x-bands.json"),
    card: join(ROOT, "data", "card-q1.json"),
  };
}

let cache: { key: string; src: Source; summaries: Map<string, Summary>; byId: Map<string, CompanyFin>; rowsById: Map<string, FeatureRow[]>; axes: Map<string, CompanyAxes>; signals: GrowthData["signals"]; medians: Map<string, FeatureRow["median"]> } | null = null;

const mtime = (p: string) => (existsSync(/*turbopackIgnore: true*/ p) ? statSync(/*turbopackIgnore: true*/ p).mtimeMs : 0);

function load() {
  const p = paths();
  const key = [p.features, p.tree, p.evalReport, p.fin, p.annualTree, p.q1Tree, p.rollingBands, p.card].map(mtime).join(":");
  if (cache && cache.key === key) return cache;
  const features = readJson<{ rows: FeatureRow[] }>(p.features);
  if (!features) throw new Error("데이터가 없습니다: npm run build-financials, npm run build-quarterly(키 필요) 뒤 npm run build-features-q1을 실행하세요.");
  let companies: CompanyFin[] = existsSync(/*turbopackIgnore: true*/ p.fin)
    ? readdirSync(/*turbopackIgnore: true*/ p.fin)
        .filter((f) => /^dart-\d{8}\.json$/.test(f))
        .map((f) => JSON.parse(readFileSync(/*turbopackIgnore: true*/ `${p.fin}/${f}`, "utf-8")) as CompanyFin)
    : [];
  const src: Source = {
    companies,
    rows: features.rows,
    tree: readJson<Tree>(p.tree),
    evalReport: readJson(p.evalReport),
    annualTree: p.annualTree ? readJson<Tree>(p.annualTree) : null,
    q1Tree: p.q1Tree ? readJson<Tree>(p.q1Tree) : null,
    rollingBands: p.rollingBands ? readJson(p.rollingBands) : null,
    card: readJson<{ companies: Record<string, CardQ1> }>(p.card)?.companies || {},
  };
  const rowsById = new Map<string, FeatureRow[]>();
  for (const r of src.rows) rowsById.set(r.companyId, [...(rowsById.get(r.companyId) || []), r]);
  companies = companies.map(withApiFiled); // build-features와 같은 공시일 (주요계정 접수일 대체 포함)
  const byId = new Map(companies.map((c) => [c.companyId, c]));
  const axes = buildAxes(src.rows);
  const summaries = new Map(companies.map((c) => [c.companyId, withAxes(summarize(c, rowsById.get(c.companyId) || [], src.tree).summary, axes)]));
  const base = { key, src, summaries, byId, rowsById, axes, medians: new Map<string, FeatureRow["median"]>() };
  // 업종(2자리)·연도별 g1 중앙값: 같은 업종·연도의 행은 모두 같은 중앙값을 갖는다 (featuresAt groupMedian)
  const medians = base.medians;
  for (const r of src.rows) if (!medians.has(`${r.industry}|${r.year}`)) medians.set(`${r.industry}|${r.year}`, r.median);
  cache = { ...base, signals: signals(base, latestOf(src.rows)), medians };
  return cache;
}

/** 요약에 다섯 축 상·중·하를 붙인다 (예측한 회사만, 같은 기준연도 행일 때) */
function withAxes(s: Summary, axes: Map<string, CompanyAxes>): Summary {
  const a = axes.get(s.companyId);
  if (s.status !== "ok" || !a || a.year !== s.year) return s;
  return { ...s, axes: Object.fromEntries(a.axes.map((x) => [x.key, x.level])) as Record<AxisKey, Level | null> };
}

/** 한 회사의 예측과 예외 (화면·테스트 공통) */
export function summarize(c: CompanyFin, rows: FeatureRow[], tree: Tree | null): { summary: Summary; prediction: Prediction | null; row: FeatureRow | null } {
  const base = { companyId: c.companyId, name: c.name, induty_code: c.induty_code, industry: industry2(c.induty_code) };
  const empty = { year: null, filed: null, growth: null, ratio: null, band: null, held: false, operatingProfit: null, netProfit: null, g1: null, axes: null };
  const revenueYears = Object.values(c.years).filter((y) => y.revenue !== null).length;
  if (c.excluded) return { summary: { ...base, ...empty, status: "excluded", reason: `${c.excluded}이라 매출 성장을 예측하지 않습니다.` }, prediction: null, row: null };
  if (revenueYears < MIN_YEARS)
    return { summary: { ...base, ...empty, status: "short", reason: `재무 자료가 ${revenueYears}년뿐이라(2년 미만) 매출 증가율을 계산할 수 없어 예측하지 않습니다.` }, prediction: null, row: null };
  const row = [...rows].sort((a, b) => b.year - a.year)[0] || null;
  if (!row) return { summary: { ...base, ...empty, status: "nodata", reason: `예측 시점(${AS_OF_TEXT})까지 제출한 사업보고서가 없어 예측하지 않습니다.` }, prediction: null, row: null };
  const y = c.years[String(row.year)];
  const known = {
    year: row.year,
    filed: row.filed,
    operatingProfit: y && y.operatingIncome !== null ? y.operatingIncome > 0 : null,
    netProfit: row.features.profit === null ? null : row.features.profit === 1,
    g1: row.features.g1,
    axes: null, // load()에서 채운다 (모든 회사 행이 있어야 순위를 매김)
  };
  if (!tree) return { summary: { ...base, ...known, growth: null, ratio: null, band: null, held: false, status: "nomodel", reason: "학습한 모델이 아직 없습니다." }, prediction: null, row };
  const prediction = predict(tree, row.features);
  if (prediction.held)
    // 1분기·계절성 값이 없어 결측 방향으로 판단됨: 예측하지 않고 판단 어려움 (12/18 사용자 결정)
    return { summary: { ...base, ...known, growth: null, ratio: null, band: "unclear", held: true, status: "ok", reason: null }, prediction, row };
  return { summary: { ...base, ...known, growth: prediction.growth, ratio: prediction.ratio, band: bandOf(prediction.ratio), held: false, status: "ok", reason: null }, prediction, row };
}

const PRE_FIX = "매출 계정 수정 전 자료(주요계정 API에 매출 행이 없던 회사·연도가 빈 채로)";

function modelInfo(src: Source): ModelInfo | null {
  const t = src.tree;
  if (!t) return null;
  const e = src.evalReport?.test;
  const q1 = e;
  const fixed = src.evalReport?.before_fix || null;
  return {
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
            ? [{ name: "연간만", accuracy: src.annualTree.test.accuracy, n: src.annualTree.test.n, note: `예측 시점이 다음 해 4월 1일(또는 법정 제출 기한)이고 시험 ${src.annualTree.test.n.toLocaleString()}행이라, 나머지(1분기 기한 다음 날)와 조건이 다릅니다.${fixed ? ` ${PRE_FIX}.` : ""}` }]
            : []),
          ...(src.q1Tree ? [{ name: "1분기", accuracy: src.q1Tree.test.accuracy, n: src.q1Tree.test.n, note: fixed ? PRE_FIX : undefined }] : []),
          ...(fixed ? [{ name: "1분기+추가 특징", accuracy: fixed.accuracy, n: fixed.n, note: PRE_FIX }] : []),
          { name: fixed ? "매출 계정 수정 후 같은 설정" : "1분기+추가 특징(계절성·성장 가속도 등)", accuracy: t.test.accuracy, n: t.test.n },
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
    rolling_mean: src.evalReport?.chosen?.valid_mean ?? null,
    revision: fixed
      ? { rolling_before: fixed.rolling_valid_mean, rolling_after: fixed.rolling_valid_mean_after, test_before: fixed.accuracy, test_after: t.test.accuracy, n_before: fixed.n, n_after: t.test.n }
      : null,
  };
}

/** 작년 1분기가 그 전 2년 평균보다 이만큼 이상 낮으면 주의 문구 (12/18 사용자 결정) */
export const LOW_BASE = 0.2;
/** 1분기 매출 증가율이 이 이상(2배)이거나 이 이하(절반)면 "숫자가 크게 바뀜" 주의 (12/18 사용자 결정) */
export const BIG_UP = 1;
export const BIG_DOWN = -0.5;
/** 업종 1분기 중앙값이 전체 상장사 1분기 중앙값과 이만큼 넘게 다르면 "업종 비교가 맞지 않을 수 있음" 주의 (12/18, 지금은 업종 66만) */
export const ODD_INDUSTRY = 0.5;

/** 회사 카드 표시 자료: 1분기 매출 표, 업종 비교 회사 목록, 주의 문구. 계산 규칙은 lib/features-q1.ts와 같다 */
export function cardInfo(co: CompanyFin, row: FeatureRow, all: CompanyFin[], card: Record<string, CardQ1>): CardInfo {
  const t = row.year;
  const asOf = q1AsOf(t);
  const mine = card[co.companyId];
  const seen = (y: number) => {
    const p = mine?.q1[String(y)];
    return p && p.filed && p.filed <= asOf ? p : null;
  };
  const a = seen(t + 1);
  const b = seen(t);
  const div: "연결" | "별도" = a && b ? (a.CFS !== null && b.CFS !== null ? "연결" : "별도") : co.years[String(t)]?.fs || "연결";
  const key = div === "연결" ? "CFS" : "OFS";
  const years = [t - 2, t - 1, t, t + 1].map((y) => {
    const p = seen(y);
    return { year: y, revenue: p ? p[key] : null, filed: p?.filed ?? null, rcept_no: p?.rcept_no ?? null };
  });
  const [r2, r1, r0] = years.map((y) => y.revenue);
  const lowBase = r0 !== null && r1 !== null && r2 !== null && r1 > 0 && r2 > 0 && r0 < (1 - LOW_BASE) * ((r1 + r2) / 2);
  const oi = co.years[String(t)]?.operatingIncome;
  const q3p = mine?.q3[String(t)];
  const q3 = q3p && q3p.filed && q3p.filed <= asOf ? { year: t, filed: q3p.filed, rcept_no: q3p.rcept_no } : null;
  // 업종 비교: t+1년 1분기 업종 중앙값에 실제로 들어간 회사 (features-q1 peerMedian과 같은 규칙)
  const ind = industry2(co.induty_code);
  const vals = all.filter((c) => !c.excluded && card[c.companyId]?.q1g[String(t)] !== undefined).map((c) => ({ c, g: card[c.companyId].q1g[String(t)] }));
  const same = vals.filter((x) => industry2(x.c.induty_code) === ind);
  const scope = same.length >= MIN_INDUSTRY ? ("업종" as const) : ("전체" as const);
  const use = scope === "업종" ? same : vals;
  const q1g = row.features?.q1_g ?? null;
  const indMed = median(use.map((x) => x.g));
  const allMed = median(vals.map((x) => x.g));
  const revOf = (c: CompanyFin) => {
    const y = c.years[String(t)];
    return y && y.filed && y.filed <= asOf ? y.revenue : null;
  };
  return {
    q1: { div, years },
    q3,
    peers: {
      scope,
      n: use.length,
      median: indMed,
      list: scope === "업종" ? same.map((x) => ({ companyId: x.c.companyId, name: x.c.name, q1g: x.g, revenue: revOf(x.c) })).sort((p, q) => (q.revenue ?? -Infinity) - (p.revenue ?? -Infinity)) : [],
    },
    cautions: {
      opLoss: oi !== null && oi !== undefined && oi < 0,
      lowBase,
      bigChange: q1g === null ? null : q1g >= BIG_UP ? "up" : q1g <= BIG_DOWN ? "down" : null,
      oddIndustry: scope === "업종" && indMed !== null && allMed !== null && Math.abs(indMed - allMed) > ODD_INDUSTRY ? { median: indMed, all: allMed } : null,
    },
  };
}

const latestOf = (rows: FeatureRow[]) => rows.reduce<number | null>((m, r) => (m === null || r.year > m ? r.year : m), null);

export function growthData(): GrowthData {
  const c = load();
  const latest = latestOf(c.src.rows);
  return {
    model: modelInfo(c.src),
    latestYear: latest,
    companies: [...c.summaries.values()].sort((a, b) => a.name.localeCompare(b.name, "ko")),
    basis: latest === null ? null : { year: latest + 1, predictAt: dayAfter(q1AsOf(latest)) },
    signals: c.signals,
  };
}

function signals(c: Omit<NonNullable<typeof cache>, "signals">, latest: number | null): GrowthData["signals"] {
  const all = [...c.byId.values()];
  const pick = (band: "up" | "down") => {
    const out: Signal[] = [];
    for (const s of c.summaries.values()) {
      if (s.status !== "ok" || s.band !== band || s.held || s.year !== latest) continue;
      const co = c.byId.get(s.companyId)!;
      const row = (c.rowsById.get(s.companyId) || []).find((r) => r.year === s.year)!;
      const f = row.features;
      const q1g = f.q1_g ?? null;
      const med = f.ind_q1_med ?? null;
      if (q1g === null || med === null) continue;
      const k = cardInfo(co, row, all, c.src.card).cautions;
      if (k.lowBase || k.opLoss || k.bigChange || k.oddIndustry) continue;
      const m = c.axes.get(s.companyId)?.axes.find((a) => a.key === "margin");
      out.push({ companyId: s.companyId, name: s.name, induty_code: s.induty_code, q1_g: q1g, ind_q1_med: med, est_rel: f.est_rel ?? null, diff: q1g - med, margin: m?.level ?? null, marginScope: m?.scope ?? null });
    }
    return out.sort((a, b) => (band === "up" ? b.diff - a.diff : a.diff - b.diff) || a.name.localeCompare(b.name, "ko")).slice(0, SIGNAL_N);
  };
  return { up: pick("up"), down: pick("down") };
}

export function growthChart(co: CompanyFin, rows: FeatureRow[], all: FeatureRow[], medians: Map<string, FeatureRow["median"]>): GrowthChart {
  const ys = all.map((r) => r.year);
  const first = Math.min(...ys);
  const last = Math.max(...ys);
  const years = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  const ind = industry2(co.induty_code);
  const byYear = new Map(rows.map((r) => [r.year, r]));
  const company = years.map((t) => byYear.get(t)?.features.g1 ?? null);
  const med = years.map((t) => byYear.get(t)?.median ?? medians.get(`${ind}|${t}`) ?? null);
  // 연결·별도 기준이 전년과 다른 해의 점 (증가율은 그대로 계산되어 있음, 12/18 발견) → 속이 빈 점과 문장
  const fsChanged = years.map((t, i) => company[i] !== null && !!co.years[String(t - 1)] && co.years[String(t)]?.fs !== co.years[String(t - 1)].fs);
  const gaps = years.flatMap((t, i) => {
    const reason = gapReason(co, t, company[i]);
    return reason ? [{ year: t, reason }] : [];
  });
  const scope = med.filter((m) => m).at(-1)?.scope ?? null;
  return { years, company, fsChanged, median: med.map((m) => m?.value ?? null), medianScope: scope, gaps, lines: [...gapLines(gaps), ...fsLines(years.filter((_, i) => fsChanged[i]))] };
}

export function companyDetail(id: string): Detail | null {
  const c = load();
  const co = c.byId.get(id);
  if (!co) return null;
  const rows = c.rowsById.get(id) || [];
  const { summary, prediction, row } = summarize(co, rows, c.src.tree);
  const ax = c.axes.get(id);
  return {
    ...withAxes(summary, c.axes),
    fiveAxes: ax && row && ax.year === row.year ? ax : null,
    chart: summary.status === "ok" ? growthChart(co, rows, c.src.rows, c.medians) : null,
    prediction,
    card: row && summary.status === "ok" ? cardInfo(co, row, [...c.byId.values()], c.src.card) : null,
    latestYear: latestOf(c.src.rows),
    years: Object.entries(co.years)
      .map(([y, v]) => ({ year: Number(y), revenue: v.revenue, operatingIncome: v.operatingIncome, netIncome: v.netIncome, fs: v.fs, filed: v.filed, filedFrom: v.filedFrom || null, rcept_no: v.rcept_no, rcept_no_api: v.rcept_no_api }))
      .sort((a, b) => a.year - b.year),
    rows: rows
      .map((r) => ({ year: r.year, asOf: r.asOf, predictAt: dayAfter(r.asOf), filed: r.filed, g1: r.features.g1, median: r.median, features: r.features }))
      .sort((a, b) => a.year - b.year),
  };
}
