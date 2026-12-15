// 화면에 보낼 회사 요약 (서버·클라이언트 공용). 전체 문장 대신 프롬프트 1에 보낼 문장만 보낸다.
// 12/11 v4: 단어 점수 위쪽 묶음 2개(AI 2번) 대신, 직무 수요가 드러나는 항목의 문장을 골라 회사당 1번만 보낸다.
import { scoreWords, termWords, topChunks, CHUNKS_PER_COMPANY, type Weights } from "./score";
import type { CompanyDoc, Sentence } from "./types";

export type ChunkView = { index: number; score: number; sentences: Sentence[] };
export type CompanyView = {
  companyId: string;
  name: string;
  type: CompanyDoc["type"];
  typeBasis: string;
  scale?: CompanyDoc["scale"];
  region?: CompanyDoc["region"];
  source: CompanyDoc["source"];
  corp?: CompanyDoc["corp"];
  stats: { sentences: number; dropped: number; chunks: number };
  score: number;
  chunks: ChunkView[];
  rag?: boolean; // true면 프롬프트 1 v5(RAG)로 분석한다. chunks는 색인이 없을 때(v4)에만 쓴다
};

export const NEED_CHAR_LIMIT = 20_000;
export const NEED_MAX_SENTENCES = 600; // 서버 입력 상한(DirectionsRequest)과 같게
const NEED_SECTIONS = /개요|제품|서비스|생산|설비|품질|인증|연구개발|신규|계획|투자|조직|기타\s*참고/;

/**
 * 프롬프트 1에 보낼 문장: 직무 수요가 드러나는 항목(개요·제품·생산·설비·품질·인증·연구개발·신규·계획·투자·조직·기타 참고)을 먼저,
 * 같은 쪽 안에서는 태그 단어 점수가 높은 문장부터 2만 자까지 담고, 원래 순서로 돌려준다.
 */
export function selectForNeeds(sentences: Sentence[], terms: string[], weights?: Weights, limit = NEED_CHAR_LIMIT): Sentence[] {
  const size = (s: Sentence) => s.text.length + s.section.length + 12;
  if (sentences.length <= NEED_MAX_SENTENCES && sentences.reduce((n, s) => n + size(s), 0) <= limit) return sentences;
  const words = termWords(terms);
  const rows = sentences.map((s, i) => ({ i, pri: NEED_SECTIONS.test(s.section) ? 0 : 1, score: scoreWords(s.text.toLowerCase(), words, weights) }));
  rows.sort((a, b) => a.pri - b.pri || b.score - a.score || a.i - b.i);
  const keep = new Set<number>();
  let used = 0;
  for (const r of rows) {
    const n = size(sentences[r.i]);
    if (used + n > limit) continue;
    if (keep.size >= NEED_MAX_SENTENCES) break;
    keep.add(r.i);
    used += n;
  }
  return sentences.filter((_, i) => keep.has(i));
}

/** weights: 후보 풀 전체로 계산한 단어 희귀도 (없으면 단어마다 1) */
export function viewOf(doc: CompanyDoc, terms: string[], weights?: Weights): CompanyView {
  const byId = new Map(doc.sentences.map((s) => [s.id, s]));
  const texts = doc.chunks.map((ids) => ids.map((id) => byId.get(id)?.text || ""));
  const top = topChunks(texts, terms, CHUNKS_PER_COMPANY, weights);
  return {
    companyId: doc.companyId,
    name: doc.name,
    type: doc.type,
    typeBasis: doc.typeBasis,
    scale: doc.scale,
    region: doc.region ?? null,
    source: doc.source,
    corp: doc.corp,
    stats: {
      sentences: doc.sentences.length,
      dropped: Object.values(doc.dropped).reduce((a, b) => a + b, 0),
      chunks: doc.chunks.length,
    },
    score: Math.round(top.reduce((n, c) => n + c.score, 0) * 100) / 100,
    // 묶음 하나(번호 0) = 프롬프트 1에 한 번에 보낼 문장. score는 목록의 관련도와 같은 값
    rag: !!doc.rag,
    chunks: [{ index: 0, score: Math.round(top.reduce((n, c) => n + c.score, 0) * 100) / 100, sentences: selectForNeeds(doc.sentences, terms, weights) }],
  };
}

/** 추천 목록 한 줄 (분석 전 회사 포함). score = 1차 거르기 관련도 */
export type ListItem = {
  companyId: string;
  name: string;
  type: CompanyDoc["type"];
  region?: CompanyDoc["region"];
  scale?: CompanyDoc["scale"];
  induty_code: string;
  score: number;
};
