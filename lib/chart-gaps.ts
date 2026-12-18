// 회사 카드 "연도별 매출 증가율" 그래프에서 이 회사 선이 빈 해와 그 이유 (12/18 사용자 결정).
// 그래프의 점 = 그 해 특징 행의 g1 (1분기 기준 예측 시점 q1AsOf(t) 창, lib/features.ts featuresAt).
// 행이 없거나 g1이 비면 아래 순서로 실제 자료 상태를 보고 이유를 고른다.

import type { CompanyFin } from "./financials";
import { q1AsOf } from "./features-q1";

export const GAP = {
  before: "상장·분할 전이라 자료가 없어요",
  fs: "연결·별도 기준이 바뀌어 증가율을 계산하지 않았어요",
  noRevenue: "보고서에서 매출 줄을 찾지 못했어요",
  noPrev: "전년 매출이 없어 증가율을 계산할 수 없어요",
  late: "보고서를 예측 시점 뒤에 내 비교에서 뺐어요",
  // 12/18 점검에서 "자료가 없어요"로 남던 경우를 나눔
  noFiled: "보고서 최초 제출일을 확인하지 못해 비교에서 뺐어요",
  prevNoFiled: "전년 보고서 최초 제출일을 확인하지 못해 증가율을 계산할 수 없어요",
  noNumbers: "공시 자료에서 그해 숫자를 받지 못했어요",
  other: "자료가 없어요",
} as const;
export type GapReason = (typeof GAP)[keyof typeof GAP];

/** t년 점이 빈 이유. 점이 있어야 하는데(g1 값이 있으면) null */
export function gapReason(c: CompanyFin, t: number, g1: number | null | undefined, asOfOf: (t: number) => string = q1AsOf): GapReason | null {
  if (g1 !== null && g1 !== undefined) return null;
  const asOf = asOfOf(t);
  const y = c.years[String(t)];
  const p = c.years[String(t - 1)];
  const first = Math.min(...Object.keys(c.years).map(Number));
  // 그해 숫자가 없음: 첫해 전이면 상장·분할 전(주요계정 자료는 상장 뒤부터), 중간이면 주요계정이 그해 숫자를 돌려주지 않음
  if (!y) return t < first ? GAP.before : GAP.noNumbers;
  // 공시검색에서 최초본을 못 찾았고 주요계정 접수일도 연간 예측 시점 뒤 (lib/financials.ts withApiFiled)
  if (!y.filed) return GAP.noFiled;
  if (y.filed > asOf) return GAP.late;
  if (y.revenue === null) return GAP.noRevenue;
  if (p && !p.filed) return GAP.prevNoFiled;
  // 전년: 보고서가 없거나, 예측 시점까지 안 보였거나, 매출이 없거나 0 이하
  if (!p || (p.filed as string) > asOf || p.revenue === null || p.revenue <= 0) return GAP.noPrev;
  // g1 = 매출(t)/매출(t-1) - 1이라 여기까지 오면 값이 있어야 한다 (연결·별도 바뀜은 지금 계산에서 막지 않음)
  return y.fs !== p.fs ? GAP.fs : GAP.other;
}

/** 연속된 해는 묶고, 이유별로 한 줄: "2016~2023년은 선이 없어요: 상장·분할 전이라 자료가 없어요" */
export function gapLines(gaps: { year: number; reason: GapReason }[]): string[] {
  const by = new Map<GapReason, number[]>();
  for (const g of gaps) by.set(g.reason, [...(by.get(g.reason) || []), g.year]);
  const order = Object.values(GAP);
  return [...by.entries()]
    .sort((a, b) => Math.min(...a[1]) - Math.min(...b[1]) || order.indexOf(a[0]) - order.indexOf(b[0]))
    .map(([reason, ys]) => `${yearsText(ys)}년은 선이 없어요: ${reason}`);
}

/** 연속된 해는 묶음: [2016..2023, 2025] → "2016~2023, 2025" */
export function yearsText(ys: number[]): string {
  const s = [...ys].sort((a, b) => a - b);
  const runs: string[] = [];
  for (let i = 0; i < s.length; ) {
    let j = i;
    while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
    runs.push(i === j ? `${s[i]}` : `${s[i]}~${s[j]}`);
    i = j + 1;
  }
  return runs.join(", ");
}

/** 연결·별도 기준이 전년과 바뀐 해 (점은 속이 빈 점): "2021년은 연결·별도 기준이 바뀌어 증가율에 그 차이가 섞여 있을 수 있어요" */
export function fsLines(ys: number[]): string[] {
  return ys.length ? [`${yearsText(ys)}년은 연결·별도 기준이 바뀌어 증가율에 그 차이가 섞여 있을 수 있어요`] : [];
}
