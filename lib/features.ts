// 특징·라벨 (12/15 Must 2·3). 학습(ml/train_tree.py)과 앱이 같은 숫자를 쓰도록 특징은 여기서만 계산한다.
//
// 예측 시점 (12/15 사용자 결정): 모든 회사 공통 max(t+1년 4월 1일, 법정 제출 기한) (cutoffOf, lib/financials.ts). 이 날을 asOf라 한다.
//   t년 사업보고서 최초 제출일이 asOf보다 늦은 회사는 그 해 특징·학습·업종 중앙값에서 뺀다 (제외 수를 센다).
//   숫자는 주요계정 API의 정정 반영 숫자이고, "언제 알 수 있었나"(시점)만 최초 제출일 기준으로 판단한다.
//   "알 수 있다" = 그 숫자가 실린 사업보고서의 최초 제출일 ≤ asOf. 다른 회사 값도 같은 기준 (업종 중앙값).
//   모든 값은 view().get으로만 읽고, 읽은 값의 최초 제출일 중 가장 늦은 날(sourceMax)을 기록한다 → assertNoLeak로 검사.
//   g1          매출 증가율 1년 = 매출(t) / 매출(t-1) - 1  (매출(t-1) > 0일 때)
//   g1_prev     작년 매출 증가율 = 매출(t-1) / 매출(t-2) - 1          (A안)
//   g3          3년 연평균 매출 증가율 = (매출(t) / 매출(t-3))^(1/3) - 1  (B안)
//   margin      영업이익률 = 영업이익(t) / 매출(t)
//   margin_chg  영업이익률 변화 = margin(t) - margin(t-1)
//   profit      순이익 흑자 = 당기순이익(t) > 0 ? 1 : 0
//   rel_g1      업종 중앙값 대비 매출 증가율 = g1 - (같은 업종(코드 2자리) 회사들의 g1 중앙값)
//               중앙값은 asOf(예측 시점)까지 t년 보고서 최초 제출본을 낸 회사만으로 계산, 그 업종 회사가 5곳 미만이면 전체 중앙값
// 라벨 (미래 값, 특징에는 쓰지 않음): t+1년 매출 증가율이 같은 해 업종 중앙값보다 높으면 1, 아니면 0. 같으면 0.
//   라벨 중앙값도 같은 규칙: t+1년의 예측 시점까지 t+1년 보고서를 낸 회사로 (업종 5곳 미만이면 전체).
//   라벨 자체는 그 회사의 t+1년 증가율로 정한다 (t+1년 보고서를 늦게 냈어도 라벨은 있다. 라벨은 맞힐 대상이지 특징이 아니다).
// 빈 값은 null로 둔다 (행을 버리지 않는다, 사용자 결정).
import { cutoffOf, type CompanyFin } from "./financials";
export { cutoffOf };

export const MIN_INDUSTRY = 5;
export const FEATURES_A = ["g1", "g1_prev", "margin", "margin_chg", "profit", "rel_g1"] as const;
export const FEATURES_B = ["g1", "g3", "margin", "margin_chg", "profit", "rel_g1"] as const;
export const ALL_FEATURES = ["g1", "g1_prev", "g3", "margin", "margin_chg", "profit", "rel_g1"] as const;
export type FeatureName = (typeof ALL_FEATURES)[number];
/** 1분기 모드에서 더하는 특징 후보 (lib/features-q1.ts) */
// 12/16 추가 특징 후보 (1분기 시점 그대로, 정보만 늘림. lib/features-q1.ts 머리 설명)
export const Q1X_FEATURES = ["q4_g", "accel", "q1_share", "est_rel", "q1_oi_g", "ind_q1_med", "ind_q1_med_chg"] as const;
export const Q1_FEATURES = ["q1_g", "q1_rel", "q1_margin", "asset_g", "debt_ratio", ...Q1X_FEATURES] as const;
export type Q1FeatureName = (typeof Q1_FEATURES)[number];
export const Q1_FEATURE_LABELS: Record<Q1FeatureName, string> = {
  q1_g: "1분기 매출 증가율(전년 동기 대비)",
  q1_rel: "업종 중앙값 대비 1분기 매출 증가율",
  q1_margin: "1분기 영업이익률",
  asset_g: "자산 증가율(1분기 말, 전년 동기 대비)",
  debt_ratio: "부채비율(1분기 말, 부채/자본)",
  q4_g: "직전 4분기 매출 증가율(전년 동기 대비)",
  accel: "성장 가속도",
  q1_share: "평소 1분기 매출 비중",
  est_rel: "계절성 보정 연간 매출의 업종 대비 증가율",
  q1_oi_g: "1분기 영업이익 증가율(전년 동기 대비)",
  ind_q1_med: "업종 1분기 매출 증가율 중앙값",
  ind_q1_med_chg: "업종 1분기 중앙값의 전년 대비 변화",
};
/** 예측 시점 규칙: t → 그 해 특징에 쓸 수 있는 마지막 제출일(포함). 기본은 사업보고서 기준 cutoffOf */
export type AsOfRule = (t: number) => string;
/** 화면 이름 (ml/train_tree.py LABELS와 같게) */
export const FEATURE_LABELS: Record<FeatureName, string> = {
  g1: "매출 증가율(1년)",
  g1_prev: "작년 매출 증가율",
  g3: "매출 증가율(3년 연평균)",
  margin: "영업이익률",
  margin_chg: "영업이익률 변화",
  profit: "순이익 흑자(1=흑자)",
  rel_g1: "업종 중앙값 대비 매출 증가율",
};

/** 화면 모드: 연간(가짜 데이터) / 1분기 (12/18부터 실제 데이터) */
export type Mode = "annual" | "q1";
export const AS_OF_TEXT: Record<Mode, string> = {
  annual: "다음 해 4월 1일 또는 법정 제출 기한 중 늦은 날",
  q1: "다음 해 1분기 보고서 법정 제출 기한의 다음 날",
};
/** 화면·트리에서 쓰는 모든 특징 이름 (연간 + 1분기 모드) */
export type AnyFeature = FeatureName | Q1FeatureName;
export const ALL_LABELS: Record<AnyFeature, string> = { ...FEATURE_LABELS, ...Q1_FEATURE_LABELS };
/** 1분기·계절성 특징: 판단 경로에서 이 값이 없어 결측 방향으로 갔으면 화면에서 예측하지 않고 판단 어려움으로 둔다 (12/18 사용자 결정, ml/train_q1x.py HOLD와 같게) */
export const HOLD_IF_MISSING: readonly AnyFeature[] = ["q1_g", "q1_rel", "q1_margin", "q1_oi_g", "accel", "q1_share", "est_rel"];

export type FeatureRow = {
  companyId: string;
  name: string;
  industry: string; // 업종코드 2자리
  year: number; // t
  asOf: string; // 예측 시점 = max(t+1년 4월 1일, 법정 제출 기한) YYYYMMDD (모든 회사 공통)
  filed: string; // 이 회사 t년 사업보고서 최초 제출일 (≤ asOf)
  sourceMax: string; // 특징에 쓴 숫자가 실린 보고서의 최초 제출일 중 가장 늦은 날 (≤ asOf여야 함)
  fs: "연결" | "별도";
  features: Record<FeatureName, number | null> & Partial<Record<Q1FeatureName, number | null>>;
  // 12/16 추가 특징마다 읽은 숫자의 최초 제출일 중 가장 늦은 날 (값이 있는 특징만). assertNoLeak이 하나씩 검사한다
  sources?: Partial<Record<Q1FeatureName, string>>;
  median: { scope: "업종" | "전체"; value: number | null; n: number }; // rel_g1에 쓴 g1 중앙값
  // 라벨 (t+1년 사업보고서가 있어야 생김)
  g1_next: number | null;
  median_next: { scope: "업종" | "전체"; value: number | null; n: number } | null;
  label: 0 | 1 | null;
};

export const industry2 = (code: string) => (code || "").slice(0, 2);

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export const growth = (cur: number | null, prev: number | null) => (cur !== null && prev !== null && prev > 0 ? cur / prev - 1 : null);
const round = (x: number | null) => (x === null || !Number.isFinite(x) ? null : Math.round(x * 1e6) / 1e6);

type Field = "revenue" | "operatingIncome" | "netIncome";

/** asOf 시점에 보이는 숫자만 읽는 창 (그 숫자가 실린 보고서의 최초 제출일 ≤ asOf). 읽은 값의 최초 제출일을 기록한다. */
export function view(asOf: string) {
  let sourceMax = "";
  return {
    get(c: CompanyFin, year: number, field: Field): number | null {
      const y = c.years[String(year)];
      if (!y || !y.filed || y.filed > asOf) return null;
      const v = y[field];
      if (v !== null && y.filed > sourceMax) sourceMax = y.filed;
      return v;
    },
    get sourceMax() {
      return sourceMax;
    },
  };
}

/** g1을 asOf 시점 창으로 계산 */
const g1Of = (v: ReturnType<typeof view>, c: CompanyFin, t: number) => growth(v.get(c, t, "revenue"), v.get(c, t - 1, "revenue"));

function groupMedian(values: { industry: string; g: number }[], ind: string) {
  const same = values.filter((x) => x.industry === ind);
  if (same.length >= MIN_INDUSTRY) return { scope: "업종" as const, value: median(same.map((x) => x.g)), n: same.length };
  return { scope: "전체" as const, value: median(values.map((x) => x.g)), n: values.length };
}

export type Skip = "공시일 없음" | "예측 시점 이후 제출";
/** t년 특징을 만들 수 없는 이유 (t년 자료가 아예 없으면 null) */
export function skipReason(c: CompanyFin, t: number, asOfOf: AsOfRule = cutoffOf): Skip | null {
  const y = c.years[String(t)];
  if (!y) return null;
  if (!y.filed) return "공시일 없음";
  if (y.filed > asOfOf(t)) return "예측 시점 이후 제출";
  return null;
}

/** 회사 c의 t년 특징 (예측 시점 창 안의 숫자만). 그때까지 t년 보고서를 내지 않았으면 null */
export function featuresAt(c: CompanyFin, t: number, all: CompanyFin[], asOfOf: AsOfRule = cutoffOf): Omit<FeatureRow, "g1_next" | "median_next" | "label"> | null {
  const y = c.years[String(t)];
  if (!y || !y.filed) return null; // 공시일을 모르면 시점을 정할 수 없다
  const asOf = asOfOf(t);
  if (y.filed > asOf) return null; // 예측 시점 이후 제출: 그 해 특징·학습·중앙값에서 뺀다
  const v = view(asOf);
  const rev = (k: number) => v.get(c, k, "revenue");
  const oi = (k: number) => v.get(c, k, "operatingIncome");
  const ni = v.get(c, t, "netIncome");
  const margin = (k: number) => {
    const r = rev(k);
    const o = oi(k);
    return r !== null && o !== null && r > 0 ? o / r : null;
  };
  const g1 = g1Of(v, c, t);
  const r0 = rev(t);
  const r3 = rev(t - 3);
  const g3 = r0 !== null && r3 !== null && r3 > 0 && r0 > 0 ? Math.pow(r0 / r3, 1 / 3) - 1 : null;
  const m0 = margin(t);
  const m1 = margin(t - 1);
  const ind = industry2(c.induty_code);
  // 업종 중앙값: 같은 창(asOf)으로 다른 회사들의 t년 g1
  const peers = all.map((p) => ({ industry: industry2(p.induty_code), g: g1Of(v, p, t) })).filter((x): x is { industry: string; g: number } => x.g !== null);
  const med = groupMedian(peers, ind);
  return {
    companyId: c.companyId,
    name: c.name,
    industry: ind,
    year: t,
    asOf,
    filed: y.filed,
    sourceMax: v.sourceMax,
    fs: y.fs,
    features: {
      g1: round(g1),
      g1_prev: round(growth(rev(t - 1), rev(t - 2))),
      g3: round(g3),
      margin: round(m0),
      margin_chg: round(m0 !== null && m1 !== null ? m0 - m1 : null),
      profit: ni === null ? null : ni > 0 ? 1 : 0,
      rel_g1: round(g1 !== null && med.value !== null ? g1 - med.value : null),
    },
    median: { ...med, value: round(med.value) },
  };
}

/** 라벨용 y년 업종 중앙값: y년의 예측 시점(사업보고서 기준 cutoffOf)까지 y년 보고서를 낸 회사로. 1분기 모드에서도 라벨은 그대로 */
function nextMedians(all: CompanyFin[], y: number) {
  const v = view(cutoffOf(y));
  const values = all.map((p) => ({ industry: industry2(p.induty_code), g: g1Of(v, p, y) })).filter((x): x is { industry: string; g: number } => x.g !== null);
  return (ind: string) => groupMedian(values, ind);
}

/** 전체 회사·연도의 특징과 라벨. 제외된 회사(매출액 계정 없음)는 받지 않는다고 가정한다. skipped = 연도별 빠진 회사 수 */
export type Extra = (
  c: CompanyFin,
  t: number,
  asOf: string,
) => { features: Partial<Record<Q1FeatureName, number | null>>; sourceMax: string; sources?: Partial<Record<Q1FeatureName, string>> };
export function buildRows(
  all: CompanyFin[],
  years: number[],
  opts: { asOfOf?: AsOfRule; extra?: Extra } = {},
): FeatureRow[] & { skipped?: Record<number, Record<Skip, number>> } {
  const asOfOf = opts.asOfOf || cutoffOf;
  const rows: FeatureRow[] & { skipped?: Record<number, Record<Skip, number>> } = [];
  rows.skipped = {};
  const full = view("99999999");
  for (const t of years) {
    const nm = nextMedians(all, t + 1);
    const sk: Record<Skip, number> = { "공시일 없음": 0, "예측 시점 이후 제출": 0 };
    rows.skipped[t] = sk;
    for (const c of all) {
      const why = skipReason(c, t, asOfOf);
      if (why) sk[why]++;
      const f = featuresAt(c, t, all, asOfOf);
      if (!f) continue;
      if (opts.extra) {
        const x = opts.extra(c, t, f.asOf);
        Object.assign(f.features, x.features);
        if (x.sourceMax > f.sourceMax) f.sourceMax = x.sourceMax;
        if (x.sources) {
          (f as FeatureRow).sources = x.sources;
          for (const d of Object.values(x.sources)) if (d && d > f.sourceMax) f.sourceMax = d;
        }
      }
      const gn = g1Of(full, c, t + 1);
      const mn = gn === null ? null : nm(f.industry);
      rows.push({
        ...f,
        g1_next: round(gn),
        median_next: mn ? { ...mn, value: round(mn.value) } : null,
        label: gn === null || !mn || mn.value === null ? null : gn > mn.value ? 1 : 0,
      });
    }
  }
  return rows;
}

/**
 * 회귀 검사: 특징에 쓴 숫자의 최초 제출일이 예측 시점보다 늦거나, 그 행 회사가 예측 시점 뒤에 냈거나, 시점이 규칙과 다르면 실패.
 * 12/16: 추가 특징은 특징마다 쓴 숫자의 최초 제출일(sources)도 하나씩 검사한다. 값이 있는데 출처 날짜가 없어도 실패.
 */
export function assertNoLeak(rows: (Pick<FeatureRow, "companyId" | "year" | "asOf" | "filed" | "sourceMax"> & Partial<Pick<FeatureRow, "features" | "sources">>)[], asOfOf: AsOfRule = cutoffOf) {
  const lateFeature = (r: (typeof rows)[number]) => {
    for (const k of Q1X_FEATURES) {
      const v = r.features?.[k];
      const d = r.sources?.[k];
      if (v !== null && v !== undefined && !d) return `${k} 출처 날짜 없음`;
      if (d && d > r.asOf) return `${k} ${d}`;
    }
    return null;
  };
  const bad = rows.map((r) => ({ r, f: lateFeature(r) })).filter(({ r, f }) => f || r.sourceMax > r.asOf || r.filed > r.asOf || r.asOf !== asOfOf(r.year));
  if (bad.length) throw new Error(`공시일 이후 데이터가 특징에 들어감: ${bad.slice(0, 5).map(({ r, f }) => `${r.companyId} ${r.year} (asOf ${r.asOf}, 쓴 값 ${r.sourceMax}${f ? `, ${f}` : ""})`).join(", ")}`);
}
