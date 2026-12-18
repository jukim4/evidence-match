// 회사 카드 문장 (12/18 화면 정리, 사용자 결정). 숫자·모델은 그대로 두고 보여 주는 말만 정한다.
// 카드·검색·거르기 화면에는 쓰지 않는 말: 롤링 검증, 잎, McNemar, 신뢰구간, 정밀도, 재현율, B안, 특징 묶음, 판단 경로 기준값 (docs/method.md에서만)
import type { Band, Step } from "./tree";

/** 목록·거르기 칸 이름 (결론 문장에 맞춤) */
export const BAND_TEXT: Record<Band, string> = {
  up: "업종보다 더 늘 가능성 높음",
  unclear: "업종과 비슷하게 움직임", // 12/18 사용자 결정 (예전 "판단하기 어려움")
  down: "업종보다 덜 늘 가능성 높음",
};
export const HELD_SHORT = "판단 안 함 (1분기 자료 부족)";

export const MEANING = "매출 증가율을 같은 업종 회사들과 비교한 거예요. 이익이나 주가 전망은 아니에요.";

/** 결론 한 줄 (12/18 사용자 결정, 큰 글씨). current = 가장 최근 기준의 예측이면 "올해", 아니면 그 연도 */
export function conclusion(band: Band, year: number, held = false, current = true): string {
  if (held) return "판단하기 어려워요"; // 1분기 자료 부족으로 판단 안 함은 예전 문구 유지
  const when = current ? "올해" : `${year}년`;
  if (band === "up") return `${when} 매출, 업종보다 많이 늘 것 같아요`;
  if (band === "down") return `${when} 매출, 업종보다 적게 늘 것 같아요`;
  return "업종과 비슷하게 움직이고 있어요";
}

/** 쉬운 분수: 2~5곳 중 몇 곳으로 3%p 안에 맞으면 그것, 아니면 10곳 중 몇 곳 */
export function easyFraction(r: number): [number, number] {
  for (const d of [2, 3, 4, 5]) for (let k = 1; k < d; k++) if (Math.abs(k / d - r) <= 0.03) return [k, d];
  return [Math.round(r * 10), 10];
}

/** 근거 둘째 줄: 과거 같은 칸 회사 중 실제로 그랬던 비율 (rate = 그 칸에서 실제로 업종보다 더 늘었던 비율, 롤링 검증) */
export function pastLine(band: Band, held: boolean, rate: number | null): string | null {
  if (held || rate === null) return null;
  if (band === "unclear") return "과거 같은 판단을 받은 회사 중 업종보다 더 늘었던 곳은 절반쯤이었어요";
  const [k, d] = easyFraction(band === "up" ? rate : 1 - rate);
  return `과거 같은 판단을 받은 회사 ${d}곳 중 ${k}곳이 실제로 업종보다 ${band === "up" ? "더" : "덜"} 늘었어요`;
}

/** 근거 첫째 줄: 판단 나무 첫 질문의 숫자를 한 문장으로.
 *  첫 질문이 "짐작한 올해 1년 증가율"이면 홈 표와 같은 숫자(1분기 매출 증가율 − 업종, q1Rel)를 앞에 붙인다
 *  (12/18 사용자 결정: 홈 +90.1%p와 카드 73.9%p가 다른 숫자로 보이던 문제, 까뮤이앤씨) */
export function firstFact(s: Step | undefined, q1Rel: number | null = null): string | null {
  if (!s) return null;
  if (s.value === null) return "1분기 자료가 부족해 판단하지 않았어요";
  const v = s.value;
  const hl = (x: number) => `${n1(x)}%p ${x >= 0 ? "높아요" : "낮아요"}`;
  switch (s.feature) {
    case "est_rel":
      return q1Rel === null
        ? `${EST}이 업종보다 ${hl(v)}`
        : `1분기 매출 증가율이 업종보다 ${n1(q1Rel)}%p ${q1Rel >= 0 ? "높고" : "낮고"}, 이걸로 짐작한 올해 1년 매출 증가율은 ${hl(v)}`;
    case "q1_rel":
      return `1분기 매출 증가율이 업종보다 ${hl(v)}`;
    case "accel":
      return `1분기 매출 증가율이 작년 연간 증가율보다 ${hl(v)}`;
    case "q1_share":
      return `평소 1분기 매출이 1년 매출의 ${n1(v)}%예요`;
    case "q1_g":
      return `1분기 매출이 작년 1분기보다 ${n1(v)}% ${v >= 0 ? "늘었어요" : "줄었어요"}`;
    default:
      return `${s.label}: ${(v * 100).toFixed(1)}`;
  }
}

/** 기준 시점: "2026년 1분기 보고서 기준 (5월 16일)" (predictAt = 1분기 기한 다음 날 YYYYMMDD) */
export function basisLine(year: number, predictAt: string): string {
  return `${year}년 1분기 보고서 기준 (${Number(predictAt.slice(4, 6))}월 ${Number(predictAt.slice(6, 8))}일)`;
}

/** 기준 시점 옆: 다음 갱신(다음 해 1분기 보고서)과 실제 결과 확인(예측 대상 연도 사업보고서, 다음 해 3월) 시점 */
export function scheduleLine(year: number): string {
  return `${year + 1}년 3월에 결과 확인, 5월에 새로 예측`;
}

/** 홈 기준 시점 한 줄 = 카드와 같은 말: "2026년 1분기 보고서 기준 (5월 16일) · 2027년 3월에 결과 확인, 5월에 새로 예측" */
/** 결론 아래·홈 목록 제목 아래 회색 한 줄 (12/18 사용자 결정) */
export function shortBasisLine(year: number): string {
  return `${year}년 1분기 보고서 기준 · 다음 예측 ${year + 1}년 5월`;
}

/** 바닥 한 줄 (카드·홈 공통) */
export const accuracyLine = (acc: number) => `과거 시험에서 약 ${Math.round(acc * 100)}% 맞혔어요 · DART 공시 기준, 투자 권유가 아닙니다`;

/** 주의 문구, 중요한 순서 (12/18 사용자 결정: 첫 화면에는 첫째 하나만, 나머지는 "모든 숫자" 안).
 *  업종 비교가 맞지 않음 > 숫자가 크게 바뀜 > 작년 1분기 낮음 > 작년 영업적자 */
export type Cautions = { opLoss: boolean; lowBase: boolean; bigChange?: "up" | "down" | null; oddIndustry?: { median: number; all: number } | null };
export function cautionTexts(band: Band, held: boolean, c: Cautions): string[] {
  const out: string[] = [];
  if (c.oddIndustry)
    out.push(`이 업종은 1분기 매출 증가율 중앙값이 ${n1(c.oddIndustry.median)}%로 전체(${n1(c.oddIndustry.all)}%)와 크게 달라, 업종 비교가 맞지 않을 수 있어요`);
  if (c.bigChange) out.push(`1분기 매출이 작년의 ${c.bigChange === "up" ? "2배 넘게 늘었어요" : "절반 아래로 줄었어요"}. 인수·분할이나 일시적인 요인 때문일 수 있어요`);
  if (c.lowBase) out.push("작년 1분기가 평소보다 낮아 올해 증가율이 크게 보일 수 있어요");
  if (c.opLoss) out.push(band === "up" && !held ? "매출은 늘 것 같지만, 작년에 영업적자였어요" : "작년에 영업적자였어요");
  return out;
}

/** est_rel의 이름 (12/18: "어림한" → "짐작한", "1년" 추가) */
const EST = "1분기 실적으로 짐작한 올해 1년 매출 증가율";
const n1 = (v: number) => (Math.abs(v) * 100).toFixed(1);
const near0 = (t: number) => Math.abs(t) < 0.0005;

/** "판단 나무가 이 회사에 물은 질문" (12/18 사용자 결정): 판단 나무가 실제로 지나간 갈림마다 질문·답·보낸 쪽. 같은 특징이 두 번이면 두 질문(기준이 다름) */
export type QA = { q: string; a: string; toward: "up" | "down" };
export function questions(path: Step[]): QA[] {
  return path.map((s) => {
    const qa = askOf(s);
    return { q: qa.q, a: s.value === null ? "자료 없음" : `${qa.yes ? "예" : "아니요"} (${qa.detail})`, toward: s.toward };
  });
}

function askOf(s: Step): { q: string; yes: boolean; detail: string } {
  const t = s.threshold;
  const v = s.value ?? 0;
  const rel = (subj: string, obj: string, more: string, less: string) => {
    const detail = `${n1(v)}%p ${v >= 0 ? more : less}`;
    if (t < 0 && !near0(t)) return { q: `${subj} ${obj} ${n1(t)}%p 넘게 ${less === "뒤짐" ? "뒤졌나요" : "낮았나요"}?`, yes: s.left, detail };
    return { q: `${subj} ${obj} ${near0(t) ? "" : `${n1(t)}%p 넘게 `}${more === "앞섬" ? "앞섰나요" : "높았나요"}?`, yes: !s.left, detail };
  };
  switch (s.feature) {
    case "est_rel":
      return rel(`${EST}이`, "업종보다", "앞섬", "뒤짐");
    case "q1_rel":
      return rel("1분기 매출 증가율이", "업종보다", "앞섬", "뒤짐");
    case "accel":
      return rel("1분기 매출 증가율이", "작년 연간 증가율보다", "높음", "낮음");
    case "q1_share":
      return { q: `평소 1분기 매출이 1년 매출의 ${n1(t)}%보다 작은 편인가요?`, yes: s.left, detail: `${n1(v)}%` };
    case "q1_g":
      return t < 0
        ? { q: `1분기 매출이 작년 1분기보다 ${n1(t)}% 넘게 줄었나요?`, yes: s.left, detail: `${v < 0 ? "−" : "+"}${n1(v)}%` }
        : { q: `1분기 매출이 작년 1분기보다 ${near0(t) ? "" : `${n1(t)}% 넘게 `}늘었나요?`, yes: !s.left, detail: `${v < 0 ? "−" : "+"}${n1(v)}%` };
    default:
      return { q: `${s.label}이(가) ${(t * 100).toFixed(1)}보다 큰가요?`, yes: !s.left, detail: `${(v * 100).toFixed(1)}` };
  }
}
