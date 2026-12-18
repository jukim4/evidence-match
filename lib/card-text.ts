// 회사 카드 문장 (12/18 화면 정리, 사용자 결정). 숫자·모델은 그대로 두고 보여 주는 말만 정한다.
// 카드·검색·거르기 화면에는 쓰지 않는 말: 롤링 검증, 잎, McNemar, 신뢰구간, 정밀도, 재현율, B안, 특징 묶음, 판단 경로 기준값 (docs/method.md에서만)
import type { AnyFeature, FeatureRow } from "./features";
import type { Band, Step } from "./tree";

/** 목록·거르기 칸 이름 (결론 문장에 맞춤) */
export const BAND_TEXT: Record<Band, string> = {
  up: "업종보다 더 늘 가능성 높음",
  unclear: "업종과 비슷하게 움직임", // 12/18 사용자 결정 (예전 "판단하기 어려움")
  down: "업종보다 덜 늘 가능성 높음",
};
export const HELD_SHORT = "판단 안 함 (1분기 자료 부족)";

export const MEANING = "매출 증가율을 같은 업종 회사들과 비교한 거예요. 이익이나 주가 전망은 아니에요.";

/** 결론 한 줄: 그해(예측 대상 연도) 연간 매출임을 분명히 */
export function conclusion(band: Band, year: number, held = false): string {
  if (held) return "판단하기 어려워요"; // 1분기 자료 부족으로 판단 안 함은 예전 문구 유지
  if (band === "up") return `${year}년 연간 매출이 업종보다 더 늘 가능성이 높아요`;
  if (band === "down") return `${year}년 연간 매출이 업종보다 덜 늘 가능성이 높아요`;
  return "업종과 비슷하게 움직이고 있어요";
}

/** 결론 아래 한 줄: 과거 같은 판단을 받은 회사 중 실제로 그랬던 비율 (rate = 그 칸에서 실제로 업종보다 더 늘었던 비율) */
/** 판단 어려움 칸에서 1분기 업종 대비 증가율 차이(q1_rel)가 이보다 크면 "가까워" 대신 계절성 문장 (12/18 사용자 결정) */
export const FAR_Q1 = 0.1;

export function rateLine(band: Band, held: boolean, rate: number | null, q1Rel: number | null = null): string {
  if (held) return "1분기 자료가 부족해 판단하지 않았어요";
  if (band === "unclear" || rate === null) {
    if (q1Rel !== null && Math.abs(q1Rel) > FAR_Q1)
      return "1분기 매출은 업종과 차이가 있지만, 평소 계절 패턴을 감안한 올해 연간 추정치는 업종과 비슷해 더 늘지 덜 늘지는 반반이었어요";
    return "1분기 매출 증가율이 업종 중앙값과 가까워, 올해 업종보다 더 늘지 덜 늘지는 반반이었어요";
  }
  if (band === "up") return `과거 같은 판단을 받은 회사 10곳 중 약 ${Math.round(rate * 10)}곳이 실제로 업종보다 더 늘었어요`;
  return `과거 같은 판단을 받은 회사 10곳 중 약 ${Math.round((1 - rate) * 10)}곳이 실제로 업종보다 덜 늘었어요`;
}

/** 기준 시점: "2026년 1분기 보고서 기준 (5월 16일)" (predictAt = 1분기 기한 다음 날 YYYYMMDD) */
export function basisLine(year: number, predictAt: string): string {
  return `${year}년 1분기 보고서 기준 (${Number(predictAt.slice(4, 6))}월 ${Number(predictAt.slice(6, 8))}일)`;
}

/** 기준 시점 옆: 다음 갱신(다음 해 1분기 보고서)과 실제 결과 확인(예측 대상 연도 사업보고서, 다음 해 3월) 시점 */
export function scheduleLine(year: number): string {
  return `다음 갱신 ${year + 1}년 5월 · 실제 결과 확인 ${year + 1}년 3월(${year}년 사업보고서)`;
}

/** 홈 기준 시점 한 줄: "기준: 2026년 1분기 보고서(5월 16일) · 다음 갱신 2027년 5월 · 실제 결과 확인 2027년 3월(2026년 사업보고서)" */
export function homeBasisLine(year: number, predictAt: string): string {
  return `기준: ${year}년 1분기 보고서(${Number(predictAt.slice(4, 6))}월 ${Number(predictAt.slice(6, 8))}일) · ${scheduleLine(year)}`;
}

/** 바닥 한 줄 (카드·홈 공통) */
export const accuracyLine = (acc: number) => `과거 시험에서 약 ${Math.round(acc * 100)}% 맞혔어요`;

/** 주의 문구 */
export function cautionTexts(band: Band, held: boolean, c: { opLoss: boolean; lowBase: boolean }): string[] {
  const out: string[] = [];
  if (c.opLoss) out.push(band === "up" && !held ? "매출은 늘 가능성이 높지만, 작년에 영업적자였어요" : "작년에 영업적자였어요");
  if (c.lowBase) out.push("작년 1분기가 평소보다 낮아 올해 증가율이 크게 보일 수 있어요");
  return out;
}

const n1 = (v: number) => (Math.abs(v) * 100).toFixed(1);
const updown = (v: number, up: string, down: string) => (v >= 0 ? up : down);

/** "이렇게 본 이유": 판단 경로에 쓰인 특징만, 기준값 없이. 같은 특징이 두 번 나오면 한 문장 */
export function reasons(path: Step[], f: FeatureRow["features"], year: number): string[] {
  const seen = new Set<AnyFeature>();
  const out: string[] = [];
  for (const s of path) {
    if (seen.has(s.feature)) continue;
    seen.add(s.feature);
    out.push(reasonOf(s, f, year));
  }
  return out;
}

function reasonOf(s: Step, f: FeatureRow["features"], year: number): string {
  const v = s.value;
  if (v === null) return `${s.label} 값이 없어요.`;
  const q1g = f.q1_g ?? null;
  const q1Sentence = q1g === null ? "" : `${year}년 1분기 매출이 1년 전보다 ${n1(q1g)}% ${updown(q1g, "늘었어요", "줄었어요")}.`;
  switch (s.feature) {
    case "q1_rel":
      return `${q1Sentence} 같은 업종 중앙값보다 ${n1(v)}%p ${updown(v, "높아요", "낮아요")}.`.trim();
    case "q1_g":
      return q1Sentence;
    case "est_rel":
      return `평소 1분기가 1년 매출에서 차지하는 비중으로 어림하면, 올해 연간 매출 증가율이 업종 중앙값보다 ${n1(v)}%p ${updown(v, "높아요", "낮아요")}.`;
    case "accel": {
      const g1 = f.g1;
      return `1분기 매출 증가율이 작년 연간 증가율${g1 === null ? "" : `(${g1 < 0 ? "−" : ""}${n1(g1)}%)`}보다 ${n1(v)}%p ${updown(v, "높아요", "낮아요")}.`;
    }
    case "q1_share":
      return `평소 1분기 매출은 1년 매출의 약 ${n1(v)}%예요.`;
    default:
      return `${s.label}: ${(v * 100).toFixed(1)}%`;
  }
}
