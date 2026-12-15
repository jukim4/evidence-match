// 회사 사업 정리 (프롬프트 4): AI가 고른 번호를 코드가 확인하고 원문 문장을 그대로 보여 준다.
import type { Sentence } from "./types";

export const OVERVIEW_KEYS = ["main", "revenue", "projects", "plans"] as const;
export type OverviewKey = (typeof OVERVIEW_KEYS)[number];
export const OVERVIEW_LABEL: Record<OverviewKey, string> = {
  main: "주력 사업",
  revenue: "돈을 버는 곳 (매출·고객·수주)",
  projects: "진행 중인 프로젝트·연구개발·투자",
  plans: "앞으로의 계획",
};
export const OVERVIEW_PER_KEY = 3;
export type Overview = Record<OverviewKey, Sentence[]> & { dropped: number; sent: number; total: number };

const OVERVIEW_CHAR_LIMIT = 30_000;
const PRIORITY = /개요|제품|서비스|매출|수주|판매|연구개발|신규|계획|전망|투자|기타\s*참고/;

/** 보낼 문장: 3만 자 안이면 전부, 넘으면 사업 개요·제품·매출·연구개발·계획 항목을 먼저 담고 나머지를 순서대로. 원래 순서로 돌려준다 */
export function selectForOverview(sentences: Sentence[], limit = OVERVIEW_CHAR_LIMIT): Sentence[] {
  const size = (s: Sentence) => s.text.length + s.section.length + 12;
  if (sentences.reduce((n, s) => n + size(s), 0) <= limit) return sentences;
  const order = [...sentences.keys()].sort((a, b) => Number(!PRIORITY.test(sentences[a].section)) - Number(!PRIORITY.test(sentences[b].section)) || a - b);
  const keep = new Set<number>();
  let used = 0;
  for (const i of order) {
    if (used + size(sentences[i]) > limit) continue;
    keep.add(i);
    used += size(sentences[i]);
  }
  return sentences.filter((_, i) => keep.has(i));
}

/** AI 응답 확인: 보낸 목록에 없는 번호와 중복은 버리고(버린 수를 센다), 분류마다 3개까지 */
export function validateOverview(raw: Partial<Record<OverviewKey, string[]>>, sent: Sentence[], total: number): Overview {
  const byId = new Map(sent.map((s) => [s.id, s]));
  const used = new Set<string>();
  let dropped = 0;
  const out = { dropped: 0, sent: sent.length, total } as Overview;
  for (const k of OVERVIEW_KEYS) {
    out[k] = [];
    for (const id of raw[k] || []) {
      const s = byId.get(id);
      if (!s || used.has(id) || out[k].length >= OVERVIEW_PER_KEY) {
        dropped++;
        continue;
      }
      used.add(id);
      out[k].push(s);
    }
  }
  out.dropped = dropped;
  return out;
}
