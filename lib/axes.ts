// "다섯 가지로 본 이 회사" (12/18 사용자 요청). 예측이 아니라 예측 시점의 현재 순위다. 예측 모델은 쓰지 않는다.
// 값은 1분기 모드 특징 행(data/features-q1.json, 예측 시점까지 최초 제출된 숫자만)에서 그대로 가져온다.
//   매출 출발   = q1_g (t+1년 1분기 매출 증가율)
//   매출 흐름   = q4_g(직전 4분기 증가율)와 g1(작년 연간 증가율)의 평균 (하나만 있으면 그 값)
//   수익성      = q1_margin (t+1년 1분기 영업이익률)
//   수익성 변화 = q1_margin(t행) − q1_margin(t−1행) = 1분기 영업이익률의 전년 동기 대비 변화
//   재무 안정성 = debt_ratio (1분기 말 부채/자본), 낮을수록 좋음
// 순위: 같은 예측 시점(같은 기준연도 t)의 같은 업종(2자리) 행 중 값이 있는 회사. 1위가 가장 좋음, 같은 값은 같은 순위.
// 상·중·하: 순위 ≤ N/3 상, > 2N/3 하, 그 사이 중. 업종에 값 있는 회사가 5곳 미만이면 전체 상장사 기준 백분위(위와 같은 3등분).
import { MIN_INDUSTRY, type FeatureRow } from "./features";

// 이름은 12/18 사용자 결정으로 쉬운 말로 바꿨다 (예전: 매출 출발·매출 흐름·수익성·수익성 변화·재무 안정성)
export const AXES = [
  { key: "start", name: "올해 1분기 매출 증가", chip: "1분기 매출 증가 상위", better: "high" },
  { key: "flow", name: "최근 1년 매출 증가", chip: "최근 1년 매출 증가 상위", better: "high" },
  { key: "margin", name: "이익률", chip: "이익률 상위", better: "high" },
  { key: "marginChg", name: "이익률 변화", chip: "이익률 개선 상위", better: "high" },
  { key: "stability", name: "빚 부담", chip: "빚 부담 적음", better: "low" },
] as const;
/** 화면의 상·중·하 */
export const LEVEL_TEXT: Record<"상" | "중" | "하", string> = { 상: "상위", 중: "중간", 하: "하위" };
/** 펼치면 숫자 아래에 붙는 뜻 */
export const AXIS_MEANING: Record<string, string> = {
  start: "같은 업종 회사들보다 올해 매출이 빨리 늘고 있는지 봐요. 순위가 높을수록 빨리 늘고 있다는 뜻이에요.",
  flow: "한 분기가 아니라 최근 1년 동안 매출이 꾸준히 늘었는지 봐요. 순위가 높을수록 꾸준히 늘었다는 뜻이에요.",
  margin: "매출 100원을 팔아 영업이익을 얼마나 남기는지 봐요. 순위가 높을수록 많이 남긴다는 뜻이에요.",
  marginChg: "작년 같은 분기보다 이익률이 좋아졌는지 봐요. 순위가 높을수록 더 많이 좋아졌다는 뜻이에요.",
  stability: "자본에 비해 빚이 얼마나 많은지 봐요. 빚이 적을수록 순위가 높아요.",
};
export type AxisKey = (typeof AXES)[number]["key"];
export type Level = "상" | "중" | "하";
/** 축 값과 설명에 쓰는 재료 */
export type AxisParts = { q1_g: number | null; q4_g: number | null; g1: number | null; q1_margin: number | null; q1_margin_prev: number | null; debt_ratio: number | null };
export type AxisRank = {
  key: AxisKey;
  name: string;
  value: number | null;
  scope: "업종" | "전체" | null; // null = 자료 없음
  n: number; // 순위를 매긴 회사 수 (scope 기준)
  rank: number | null; // 1 = 가장 좋음
  topPct: number | null; // 전체 기준일 때 상위 몇 % (rank / n)
  level: Level | null;
};
export type CompanyAxes = { year: number; industry: string; parts: AxisParts; axes: AxisRank[] };

const mean = (xs: (number | null)[]) => {
  const v = xs.filter((x): x is number => x !== null);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};

export function axisParts(row: FeatureRow, prev: FeatureRow | null): AxisParts {
  const f = row.features;
  return { q1_g: f.q1_g ?? null, q4_g: f.q4_g ?? null, g1: f.g1 ?? null, q1_margin: f.q1_margin ?? null, q1_margin_prev: prev?.features.q1_margin ?? null, debt_ratio: f.debt_ratio ?? null };
}

export function axisValues(p: AxisParts): Record<AxisKey, number | null> {
  return {
    start: p.q1_g,
    flow: mean([p.q4_g, p.g1]),
    margin: p.q1_margin,
    marginChg: p.q1_margin !== null && p.q1_margin_prev !== null ? Math.round((p.q1_margin - p.q1_margin_prev) * 1e6) / 1e6 : null,
    stability: p.debt_ratio,
  };
}

export const levelOf = (rank: number, n: number): Level => (rank <= n / 3 ? "상" : rank > (2 * n) / 3 ? "하" : "중");

/** 1위가 가장 좋음. 같은 값은 같은 순위(자기보다 엄격히 좋은 회사 수 + 1) */
export function rankIn(v: number, pool: number[], better: "high" | "low") {
  return 1 + pool.filter((x) => (better === "high" ? x > v : x < v)).length;
}

/** 모든 행(features-q1)에서 회사마다 가장 최근 행의 다섯 축 순위 */
export function buildAxes(rows: FeatureRow[]): Map<string, CompanyAxes> {
  const byKey = new Map(rows.map((r) => [`${r.companyId}:${r.year}`, r]));
  const latest = new Map<string, FeatureRow>();
  for (const r of rows) if (!latest.has(r.companyId) || latest.get(r.companyId)!.year < r.year) latest.set(r.companyId, r);
  // 같은 기준연도 행 전체의 축 값 (순위 모집단)
  const pool = new Map<number, { companyId: string; industry: string; v: Record<AxisKey, number | null> }[]>();
  const partsOf = (r: FeatureRow) => axisParts(r, byKey.get(`${r.companyId}:${r.year - 1}`) || null);
  for (const r of rows) {
    const list = pool.get(r.year) || [];
    list.push({ companyId: r.companyId, industry: r.industry, v: axisValues(partsOf(r)) });
    pool.set(r.year, list);
  }
  const out = new Map<string, CompanyAxes>();
  for (const [id, r] of latest) {
    const parts = partsOf(r);
    const v = axisValues(parts);
    const all = pool.get(r.year) || [];
    const axes = AXES.map((a): AxisRank => {
      const value = v[a.key];
      if (value === null) return { key: a.key, name: a.name, value, scope: null, n: 0, rank: null, topPct: null, level: null };
      const same = all.filter((x) => x.industry === r.industry).map((x) => x.v[a.key]).filter((x): x is number => x !== null);
      if (same.length >= MIN_INDUSTRY) {
        const rank = rankIn(value, same, a.better);
        return { key: a.key, name: a.name, value, scope: "업종", n: same.length, rank, topPct: null, level: levelOf(rank, same.length) };
      }
      const every = all.map((x) => x.v[a.key]).filter((x): x is number => x !== null);
      const rank = rankIn(value, every, a.better);
      return { key: a.key, name: a.name, value, scope: "전체", n: every.length, rank, topPct: Math.max(1, Math.round((rank / every.length) * 100)), level: levelOf(rank, every.length) };
    });
    out.set(id, { year: r.year, industry: r.industry, parts, axes });
  }
  return out;
}

// ── 화면 문장 (카드) ──
const pc = (x: number) => `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(1)}%`;
const pv = (x: number) => `${x < 0 ? "−" : ""}${Math.abs(x * 100).toFixed(1)}`; // 부호 있는 %값 (음수만 −)
const grew = (x: number) => `${pc(x)} ${x >= 0 ? "늘었어요" : "줄었어요"}`;

/** "업종 12곳 중 3위 · 상" / "전체 상장사 기준 상위 20% · 상 (업종 회사가 5곳 미만)" / "자료 없음" */
export function rankText(a: AxisRank): string {
  if (a.scope === null) return "자료 없음";
  if (a.scope === "업종") return `업종 ${a.n}곳 중 ${a.rank}위`;
  return `전체 상장사 기준 상위 ${a.topPct}% (업종 회사가 5곳 미만)`;
}

/** 축마다 한 줄 쉬운 설명 */
export function axisLine(key: AxisKey, p: AxisParts): string {
  switch (key) {
    case "start":
      return p.q1_g === null ? "올해 1분기 매출 증가율을 계산할 자료가 없어요" : `올해 1분기 매출이 작년 1분기보다 ${grew(p.q1_g)}`;
    case "flow": {
      if (p.q4_g === null && p.g1 === null) return "최근 매출 증가율을 계산할 자료가 없어요";
      const a = p.q4_g === null ? "직전 4분기 매출 자료 없음" : `직전 4분기 매출 ${pc(p.q4_g)}`;
      const b = p.g1 === null ? "작년 연간 매출 자료 없음" : `작년 연간 매출 ${pc(p.g1)}`;
      return `${a}, ${b} (작년 대비, 둘의 평균으로 순위를 매겼어요)`;
    }
    case "margin":
      return p.q1_margin === null ? "1분기 영업이익률을 계산할 자료가 없어요" : `올해 1분기 매출 100원당 영업이익이 ${pv(p.q1_margin)}원이에요`;
    case "marginChg": {
      if (p.q1_margin === null || p.q1_margin_prev === null) return "작년 1분기와 비교할 영업이익률 자료가 없어요";
      const d = (p.q1_margin - p.q1_margin_prev) * 100;
      return `1분기 영업이익률이 작년 1분기 ${pv(p.q1_margin_prev)}%에서 ${pv(p.q1_margin)}%로 ${d >= 0 ? "+" : "−"}${Math.abs(d).toFixed(1)}%p`;
    }
    case "stability":
      return p.debt_ratio === null ? "부채비율을 계산할 자료가 없어요 (자본이 0 이하인 경우 포함)" : `1분기 말 부채가 자본의 ${Math.round(p.debt_ratio * 100)}%예요 (낮을수록 안정적)`;
  }
}

/** 예측 결론과 축 결과가 엇갈리면 한 줄 요약 (12/18 사용자 결정: 수익성 축 하나만, 성장 쪽인데 1분기 영업이익률이 하위일 때만).
 *  예: "매출은 더 늘 것 같지만 이익률은 업종 하위예요". 업종 회사가 5곳 미만이면 "전체 상장사 기준 하위" */
export function mismatchLine(band: "up" | "down" | "unclear", held: boolean, axes: AxisRank[]): string | null {
  if (held || band !== "up") return null;
  const m = axes.find((a) => a.key === "margin");
  if (!m || m.level !== "하") return null;
  return `매출은 더 늘 것 같지만 이익률은 ${m.scope === "업종" ? "업종" : "전체 상장사 기준"} 하위예요`;
}

/** 카드 첫 화면 한 줄 (12/18 사용자 결정): "같은 업종 10곳 중 · 1분기 매출 증가 6위 · 이익률 3위 · 빚 부담 많은 편" (12/18: "매출 6위"가 매출 규모로 읽혀 "증가" 추가) */
export function rankSummary(axes: AxisRank[]): string | null {
  const by = (k: AxisKey) => axes.find((a) => a.key === k);
  const shown = [by("start"), by("margin"), by("stability")].filter((a): a is AxisRank => !!a);
  if (!shown.some((a) => a.scope !== null)) return null;
  const inInd = shown.filter((a) => a.scope === "업종");
  const prefix = inInd.length ? `같은 업종 ${Math.max(...inInd.map((a) => a.n))}곳 중` : "전체 상장사 기준";
  const pos = (a: AxisRank, name: string) =>
    a.scope === null ? `${name} 자료 없음` : a.scope === "업종" ? `${name} ${a.rank}위` : `${name} 상위 ${a.topPct}%${inInd.length ? "(전체 기준)" : ""}`;
  const items = [pos(shown[0], "1분기 매출 증가"), pos(shown[1], "이익률")];
  const st = shown[2];
  if (st.level) items.push(`빚 부담 ${st.level === "상" ? "적은 편" : st.level === "하" ? "많은 편" : "보통"}`);
  return `${prefix} · ${items.join(" · ")}`;
}
