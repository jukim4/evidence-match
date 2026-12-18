// 1분기 모드 특징 (12/15 사용자 결정). 예측 시점 = t+1년 1분기 보고서 법정 기한의 다음 날.
//   그 시점에 보이는 것 = 기한(당일 포함)까지 최초 제출된 보고서. 숫자는 정정 반영 숫자, 시점은 최초 제출일 기준.
//   연간 특징(g1, g3, margin, … rel_g1)도 같은 시점 창으로 다시 계산한다 (사업보고서를 4월 이후 기한 전에 낸 회사도 들어온다).
//   라벨은 그대로 (t+1년 매출 증가율이 그해 업종 중앙값보다 높으면 1).
// 더하는 후보 (롤링 검증으로 쓸지 정한다, ml/train_q1.py):
//   q1_g       1분기 매출 증가율 = 1분기 매출(t+1) / 1분기 매출(t) - 1 (두 해가 같은 기준(연결끼리, 별도끼리)일 때만)
//   q1_rel     q1_g - 같은 업종(코드 2자리) q1_g 중앙값 (5곳 미만이면 전체), 같은 시점 창
//   q1_margin  1분기 영업이익률 = 1분기 영업이익(t+1) / 1분기 매출(t+1)
//   asset_g    자산 증가율 = 1분기 말 자산총계(t+1) / 1분기 말 자산총계(t) - 1 (같은 기준일 때만)
//   debt_ratio 부채비율 = 1분기 말 부채총계(t+1) / 자본총계(t+1) (자본이 0 이하면 빈 값)
// 연간 수집 때 재무상태표 행은 저장하지 않았다 → 자산·부채는 1분기 보고서 응답(같은 호출)의 재무상태표 행을 쓴다.
//
// 12/16 추가 후보 (사용자 결정: 시점은 늦추지 않고 1분기 시점에서 정보만 늘린다). 모두 같은 창(asOf = t+1년 1분기 기한)으로 읽고,
// 특징마다 읽은 숫자의 최초 제출일 중 가장 늦은 날을 sources에 남긴다 (assertNoLeak이 특징마다 검사).
// "같은 기준" = 연간 보고서의 연결/별도(fs)와 분기 보고서의 CFS/OFS가 같음 (연결=CFS, 별도=OFS).
//   q4_g        직전 4분기 매출 증가율 = 4분기(t) / 4분기(t-1) - 1, 4분기(y) = 연간 매출(y) - 3분기 누적 매출(y)
//               3분기 누적은 3분기 보고서(11014)의 누적 금액(thstrm_add_amount). 네 숫자(연간 t·t-1, 3분기 누적 t·t-1)가 모두 같은 기준일 때만.
//               3분기 보고서는 3분기 시점 모델용이 아니라 이 특징의 재료로만 쓴다.
//   accel       성장 가속도 = q1_g - g1 (1분기 증가율 - 작년(t) 연간 증가율). 둘 중 하나라도 없으면 빈 값
//   q1_share    평소 1분기 매출 비중 = 과거 3년(t, t-1, t-2) "1분기 매출 / 그해 연간 매출"의 평균.
//               그해 1분기와 연간이 같은 기준이고 0 < 비중 < 1인 해만 쓰고, 그런 해가 2년 이상일 때만 만든다.
//   est_rel     1분기로 추정한 연간 매출(t+1) = 1분기 매출(t+1) / q1_share. est_g = 추정 연간 / 연간 매출(t) - 1
//               (1분기(t+1)가 연간(t)과 같은 기준일 때만). est_rel = est_g - 같은 업종 est_g 중앙값 (5곳 미만이면 전체)
//   q1_oi_g     1분기 영업이익 증가율 = 1분기 영업이익(t+1) / 1분기 영업이익(t) - 1 (같은 기준, 전년 1분기 영업이익 > 0일 때만. 매출 증가율과 같은 규칙)
//   ind_q1_med  업종 1분기 매출 증가율 중앙값 (q1_rel에 쓰는 그 중앙값, t+1년 1분기 기한까지 낸 회사로)
//   ind_q1_med_chg  ind_q1_med - 전년(t년 1분기 시점, 그때의 기한까지 낸 회사로)의 같은 업종 중앙값. 업종 5곳 미만이면 각 해 전체 중앙값
import { buildRows, growth, industry2, median, MIN_INDUSTRY, type Extra, type FeatureRow, type Q1FeatureName } from "./features";
import type { CompanyFin, YearFin } from "./financials";
import { quarterDeadline, withApiFiledQ, type QAcc, type QuarterFin } from "./quarterly";

/** 1분기 모드의 특징 시점(포함): t+1년 1분기 법정 기한 */
export const q1AsOf = (t: number) => quarterDeadline(t + 1, "11013");

const round = (x: number | null) => (x === null || !Number.isFinite(x) ? null : Math.round(x * 1e6) / 1e6);
const ratio = (a: number | null | undefined, b: number | null | undefined) => (a !== null && a !== undefined && b !== null && b !== undefined && b > 0 ? a / b : null);

/** asOf 창 안의 두 해(같은 기준) 또는 한 해 */
function windowed(q: QuarterFin | undefined, asOf: string) {
  let sourceMax = "";
  const seen = (y: number) => {
    const p = q?.periods[String(y)];
    return p && p.filed && p.filed <= asOf ? p : null;
  };
  const record = (y: number) => {
    const f = q!.periods[String(y)].filed!;
    if (f > sourceMax) sourceMax = f;
  };
  return {
    pair(y1: number, y0: number): { cur: QAcc; prev: QAcc } | null {
      const a = seen(y1);
      const b = seen(y0);
      if (!a || !b) return null;
      const div = a.CFS && b.CFS ? "CFS" : a.OFS && b.OFS ? "OFS" : null;
      if (!div) return null;
      record(y1);
      record(y0);
      return { cur: a[div]!, prev: b[div]! };
    },
    single(y: number): QAcc | null {
      const a = seen(y);
      if (!a) return null;
      record(y);
      return a.CFS || a.OFS || null;
    },
    get sourceMax() {
      return sourceMax;
    },
  };
}

function q1Growth(q: QuarterFin | undefined, t: number, asOf: string) {
  const w = windowed(q, asOf);
  const p = w.pair(t + 1, t);
  const g = p ? ratio(p.cur.revenue, p.prev.revenue) : null;
  return { g: g === null ? null : g - 1, w, p };
}

/** 연간 보고서 (asOf 창 안, 같은 기준 비교용 CFS/OFS 이름 포함) */
const DIV = { 연결: "CFS", 별도: "OFS" } as const;
function annualAt(c: CompanyFin, y: number, asOf: string): (YearFin & { filed: string; div: "CFS" | "OFS" }) | null {
  const a = c.years[String(y)];
  if (!a || !a.filed || a.filed > asOf) return null;
  return { ...a, filed: a.filed, div: DIV[a.fs] };
}
/** 분기 보고서의 한 기준 값 (asOf 창 안) */
function quarterAt(q: QuarterFin | undefined, y: number, div: "CFS" | "OFS", asOf: string): { v: QAcc; filed: string } | null {
  const p = q?.periods[String(y)];
  if (!p || !p.filed || p.filed > asOf || !p[div]) return null;
  return { v: p[div]!, filed: p.filed };
}
const latest = (...ds: string[]) => ds.reduce((m, d) => (d > m ? d : m), "");

type Val = { v: number; src: string } | null;

/** 직전 4분기 매출 증가율 (연간 - 3분기 누적, 네 숫자 같은 기준) */
function q4Growth(c: CompanyFin, q3: QuarterFin | undefined, t: number, asOf: string): Val {
  const a1 = annualAt(c, t, asOf);
  const a0 = annualAt(c, t - 1, asOf);
  if (!a1 || !a0 || a1.div !== a0.div || a1.revenue === null || a0.revenue === null) return null;
  const s1 = quarterAt(q3, t, a1.div, asOf);
  const s0 = quarterAt(q3, t - 1, a1.div, asOf);
  if (!s1 || !s0 || s1.v.revenue_add === null || s0.v.revenue_add === null) return null;
  const g = growth(a1.revenue - s1.v.revenue_add, a0.revenue - s0.v.revenue_add);
  return g === null ? null : { v: g, src: latest(a1.filed, a0.filed, s1.filed, s0.filed) };
}

/** 평소 1분기 비중 (과거 3년 t, t-1, t-2 평균, 2년 이상) */
function q1Share(c: CompanyFin, q1: QuarterFin | undefined, t: number, asOf: string): Val {
  const xs: number[] = [];
  let src = "";
  for (const y of [t, t - 1, t - 2]) {
    const a = annualAt(c, y, asOf);
    if (!a || a.revenue === null || a.revenue <= 0) continue;
    const q = quarterAt(q1, y, a.div, asOf);
    if (!q || q.v.revenue === null) continue;
    const s = q.v.revenue / a.revenue;
    if (!(s > 0 && s < 1)) continue;
    xs.push(s);
    src = latest(src, a.filed, q.filed);
  }
  return xs.length >= 2 ? { v: xs.reduce((m, x) => m + x, 0) / xs.length, src } : null;
}

/** 1분기 매출 ÷ 평소 비중으로 추정한 연간(t+1)의 증가율 (1분기(t+1)가 연간(t)과 같은 기준) */
function estGrowth(c: CompanyFin, q1: QuarterFin | undefined, t: number, asOf: string): Val {
  const sh = q1Share(c, q1, t, asOf);
  const a = annualAt(c, t, asOf);
  if (!sh || !a || a.revenue === null || a.revenue <= 0) return null;
  const q = quarterAt(q1, t + 1, a.div, asOf);
  if (!q || q.v.revenue === null) return null;
  return { v: q.v.revenue / sh.v / a.revenue - 1, src: latest(sh.src, a.filed, q.filed) };
}

/** 업종 중앙값 (5곳 미만이면 전체). 쓴 값들의 가장 늦은 출처 날짜도 */
function peerMedian(vals: { industry: string; v: number; src: string }[], ind: string): Val {
  const same = vals.filter((x) => x.industry === ind);
  const use = same.length >= MIN_INDUSTRY ? same : vals;
  const m = median(use.map((x) => x.v));
  return m === null ? null : { v: m, src: latest(...use.map((x) => x.src)) };
}

/** buildRows에 넘길 1분기 특징 계산기 (연도별 업종 값은 한 번만 계산). q3s = 3분기 보고서(11014), 없으면 q4_g는 빈 값 */
export function q1Extra(quarters: QuarterFin[], companies: CompanyFin[], q3s: QuarterFin[] = []): Extra {
  const byId = new Map(quarters.map((q) => [q.companyId, withApiFiledQ(q)]));
  const q3ById = new Map(q3s.map((q) => [q.companyId, withApiFiledQ(q)]));
  type Peer = { industry: string; v: number; src: string };
  const cache = new Map<string, Peer[]>();
  const peersOf = (key: "q1" | "est", t: number) => {
    const k = `${key}:${t}`;
    if (!cache.has(k)) {
      const asOf = q1AsOf(t);
      const out: Peer[] = [];
      for (const c of companies) {
        const q = byId.get(c.companyId);
        let x: Val = null;
        if (key === "q1") {
          const r = q1Growth(q, t, asOf);
          x = r.g === null ? null : { v: r.g, src: r.w.sourceMax };
        } else x = estGrowth(c, q, t, asOf);
        if (x) out.push({ industry: industry2(c.induty_code), ...x });
      }
      cache.set(k, out);
    }
    return cache.get(k)!;
  };
  return (c, t, asOf) => {
    const q = byId.get(c.companyId);
    const { g, w, p } = q1Growth(q, t, asOf);
    const cur = p?.cur || w.single(t + 1);
    const ind = industry2(c.induty_code);
    const med = peerMedian(peersOf("q1", t), ind);
    const medPrev = peerMedian(peersOf("q1", t - 1), ind); // 전년 1분기 시점(q1AsOf(t-1) ≤ asOf)의 값
    // 작년 연간 증가율 g1 (연간 특징과 같은 창)
    const a1 = annualAt(c, t, asOf);
    const a0 = annualAt(c, t - 1, asOf);
    const g1 = a1 && a0 ? growth(a1.revenue, a0.revenue) : null;
    const q4 = q4Growth(c, q3ById.get(c.companyId), t, asOf);
    const share = q1Share(c, q, t, asOf);
    const est = estGrowth(c, q, t, asOf);
    const estMed = est ? peerMedian(peersOf("est", t), ind) : null;
    const oi = p && p.prev.operatingIncome !== null && p.prev.operatingIncome > 0 && p.cur.operatingIncome !== null ? p.cur.operatingIncome / p.prev.operatingIncome - 1 : null;

    const sources: Partial<Record<Q1FeatureName, string>> = {};
    const put = (k: Q1FeatureName, x: Val) => {
      if (x && Number.isFinite(x.v)) sources[k] = x.src;
      return round(x ? x.v : null);
    };
    const features: Record<Q1FeatureName, number | null> = {
      q1_g: round(g),
      q1_rel: round(g !== null && med !== null ? g - med.v : null),
      q1_margin: round(cur && cur.revenue !== null && cur.revenue > 0 && cur.operatingIncome !== null ? cur.operatingIncome / cur.revenue : null),
      asset_g: round(p ? (() => {
        const r = ratio(p.cur.assets, p.prev.assets);
        return r === null ? null : r - 1;
      })() : null),
      debt_ratio: round(cur && cur.liabilities !== null && cur.equity !== null && cur.equity > 0 ? cur.liabilities / cur.equity : null),
      q4_g: put("q4_g", q4),
      accel: put("accel", g !== null && g1 !== null ? { v: g - g1, src: latest(w.sourceMax, a1!.filed, a0!.filed) } : null),
      q1_share: put("q1_share", share),
      est_rel: put("est_rel", est && estMed ? { v: est.v - estMed.v, src: latest(est.src, estMed.src) } : null),
      q1_oi_g: put("q1_oi_g", oi === null ? null : { v: oi, src: w.sourceMax }),
      ind_q1_med: put("ind_q1_med", med),
      ind_q1_med_chg: put("ind_q1_med_chg", med && medPrev ? { v: med.v - medPrev.v, src: latest(med.src, medPrev.src) } : null),
    };
    return { features, sourceMax: w.sourceMax, sources };
  };
}

/**
 * 회사 카드용 표시 자료 (12/18 화면 정리). 계산은 바꾸지 않고 특징 계산과 같은 함수(q1Growth)를 다시 쓴다.
 *   q1  : 해마다 1분기 매출(연결·별도)과 최초 제출일·접수번호 (화면은 예측 시점 창 안의 값만 보인다)
 *   q1g : t년 행의 1분기 업종 중앙값(ind_q1_med)에 들어가는 값 = q1Growth(t, q1AsOf(t)). 업종 비교의 회사 목록이 이 값으로 정해진다
 *   q3  : 3분기 보고서(직전 4분기 증가율 재료)의 최초 제출일·접수번호
 */
export type CardQ1 = {
  q1: Record<string, { CFS: number | null; OFS: number | null; filed: string | null; rcept_no: string | null }>;
  q1g: Record<string, number>;
  q3: Record<string, { filed: string | null; rcept_no: string | null }>;
};
export function cardData(companies: CompanyFin[], quarters: QuarterFin[], q3s: QuarterFin[], years: number[]): Record<string, CardQ1> {
  const byId = new Map(quarters.map((q) => [q.companyId, withApiFiledQ(q)]));
  const q3ById = new Map(q3s.map((q) => [q.companyId, withApiFiledQ(q)]));
  const out: Record<string, CardQ1> = {};
  for (const c of companies) {
    const q = byId.get(c.companyId);
    const q3 = q3ById.get(c.companyId);
    const item: CardQ1 = { q1: {}, q1g: {}, q3: {} };
    for (const [y, p] of Object.entries(q?.periods || {}))
      item.q1[y] = { CFS: p.CFS?.revenue ?? null, OFS: p.OFS?.revenue ?? null, filed: p.filed, rcept_no: p.rcept_no || p.rcept_no_api || null };
    for (const [y, p] of Object.entries(q3?.periods || {})) item.q3[y] = { filed: p.filed, rcept_no: p.rcept_no || p.rcept_no_api || null };
    for (const t of years) {
      const g = q1Growth(q, t, q1AsOf(t)).g;
      if (g !== null) item.q1g[String(t)] = round(g)!;
    }
    out[c.companyId] = item;
  }
  return out;
}

/** 1분기 모드 전체 행. q3s(3분기 보고서)는 q4_g 재료로만 쓴다 */
export function buildRowsQ1(companies: CompanyFin[], quarters: QuarterFin[], years: number[], q3s: QuarterFin[] = []): ReturnType<typeof buildRows> {
  return buildRows(companies, years, { asOfOf: q1AsOf, extra: q1Extra(quarters, companies, q3s) });
}
export type { FeatureRow };
