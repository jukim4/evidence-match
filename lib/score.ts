// 1차 거르기 (AI 호출 없음). company_terms는 이 단계에만 쓰고 판정에는 쓰지 않는다.
// 12/10 변경 (SPEC 7절과 다름): 표현을 구절 그대로 찾지 않고 단어로 나눠 센다.
//  - AI가 만든 표현은 "세포주 생존율 평가" 같은 구절이라 보고서에 글자 그대로 나오지 않아 후보가 0곳이 됐다.
//  - 점수 = 단어별 등장 횟수(묶음당 5회까지) × 희귀도. 희귀도는 후보 풀에서 그 단어가 나오는 회사가 적을수록 크다.
//    "관리·평가"처럼 거의 모든 회사에 나오는 단어는 0에 가깝고, "세포주·밸리데이션·GMP" 같은 단어가 순위를 정한다.

const STOP = new Set(["및", "등", "또는", "관련", "위한", "통한", "대한", "통해", "위해"]);
export const WORD_CAP = 5;
export type Weights = Record<string, number>;

/** 표현·태그 이름을 단어로 나눈다 (소문자, 2글자 이상, 중복 제거) */
export function termWords(terms: string[]): string[] {
  const out = new Set<string>();
  for (const t of terms)
    for (const raw of t.toLowerCase().split(/[\s·,/()[\]{}"'“”‘’:;!?<>|+&]+/)) {
      const w = raw.replace(/^[-.]+|[-.]+$/g, "");
      if ([...w].length >= 2 && !STOP.has(w)) out.add(w);
    }
  return [...out];
}

/** 소문자 글에서 단어가 몇 번 나오는지 (cap에서 멈춤) */
export function countCapped(lowerText: string, word: string, cap = WORD_CAP): number {
  let n = 0;
  for (let i = lowerText.indexOf(word); i !== -1 && n < cap; i = lowerText.indexOf(word, i + word.length)) n++;
  return n;
}

/** 묶음 점수. weights가 없으면 단어마다 1 (회사 검색처럼 후보 풀 전체를 모를 때) */
export function scoreWords(lowerText: string, words: string[], weights?: Weights): number {
  let s = 0;
  for (const w of words) {
    const weight = weights ? (weights[w] ?? 0) : 1;
    if (weight > 0) s += countCapped(lowerText, w) * weight;
  }
  return Math.round(s * 100) / 100;
}

/** 희귀도 ln((N+1)/(df+1)). companies = 회사별 묶음 글(소문자), df = 그 단어가 한 번이라도 나오는 회사 수 */
export function idfWeights(companies: string[][], words: string[]): Weights {
  const n = companies.length;
  const out: Weights = {};
  for (const w of words) {
    let df = 0;
    for (const chunks of companies) if (chunks.some((c) => c.includes(w))) df++;
    out[w] = Math.round(Math.log((n + 1) / (df + 1)) * 1000) / 1000;
  }
  return out;
}

/** 회사 점수 = 점수 높은 묶음 k개의 합 */
export function companyScore(lowerChunks: string[], words: string[], weights: Weights | undefined, k: number): number {
  const s = lowerChunks
    .map((c) => scoreWords(c, words, weights))
    .sort((a, b) => b - a)
    .slice(0, k)
    .reduce((a, b) => a + b, 0);
  return Math.round(s * 100) / 100;
}

// ── 이전 방식(구절 그대로 세기): 테스트와 비교용으로 남긴다 ──
export function countLower(lowerText: string, term: string): number {
  const t = term.trim().toLowerCase();
  if (!t) return 0;
  let n = 0;
  for (let i = lowerText.indexOf(t); i !== -1; i = lowerText.indexOf(t, i + t.length)) n++;
  return n;
}
export const countTerm = (text: string, term: string) => countLower(text.toLowerCase(), term);
export function chunkScore(texts: string[], terms: string[]): number {
  return terms.reduce((n, t) => n + countLower(texts.join("\n").toLowerCase(), t), 0);
}

/** 점수 높은 묶음 k개의 번호(0부터)와 점수. 같은 점수면 앞 묶음 */
export function topChunks(chunkTexts: string[][], terms: string[], k = 2, weights?: Weights): { index: number; score: number }[] {
  const words = termWords(terms);
  return chunkTexts
    .map((texts, index) => ({ index, score: scoreWords(texts.join("\n").toLowerCase(), words, weights) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, k);
}

export const TOP_COMPANIES = 8;
export const CHUNKS_PER_COMPANY = 2;
