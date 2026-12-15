// RAG 검색 (12/15, 사용자 결정): 찾기는 코드가 임베딩으로 하고, 해석(수요 근거인지 판단)만 Gemini가 한다.
// 이 파일은 순수 함수만 둔다 (네트워크·파일 없음): 덩어리 만들기, int8 저장 형식, 코사인 검색.
// - 덩어리(passage) = 같은 항목 안에서 이어지는 문장 1~4개, 400자 안팎. 근거 번호는 문장(S-번호) 단위로 남는다.
// - 저장: 벡터마다 최대 절댓값으로 나눠 int8(-127~127)로 줄인다. 코사인은 크기와 무관해서 배율을 따로 저장하지 않는다.
import { emptyContent, plen } from "./preprocess";
import type { Sentence } from "./types";

export const EMBED_DIM = 768;
export const PASSAGE_MIN_CHARS = 50; // 내용 없는 문장을 뺀 뒤 이보다 짧은 덩어리는 검색에서 건너뛴다
/**
 * 검색 방식. false = 태그마다 따로 상위 k개 (같은 덩어리가 여러 태그에 걸릴 수 있음)
 * true = 겹침 없이: 순위마다 태그 순서대로 아직 다른 태그가 고르지 않은 덩어리 중 가장 가까운 것
 * 12/15 회귀 테스트로 두 방식을 비교해 정한다 (개발기록 13단계).
 */
export const RAG_EXCLUSIVE = false;
export const PASSAGE_CHARS = 400;
export const PASSAGE_SENTENCES = 4;
export const TOP_K = 3; // 태그마다 가져올 덩어리 수

export type Passage = { ids: string[]; section: string };

/** 같은 항목 안에서 이어지는 문장을 400자·4문장까지 묶는다. 한 문장이 400자를 넘으면 그 문장 하나가 덩어리다 */
export function passagesOf(sentences: Sentence[], maxChars = PASSAGE_CHARS, maxSentences = PASSAGE_SENTENCES): Passage[] {
  const out: Passage[] = [];
  let cur: Passage | null = null;
  let len = 0;
  for (const s of sentences) {
    const n = s.text.length;
    if (cur && cur.section === s.section && cur.ids.length < maxSentences && len + n <= maxChars) {
      cur.ids.push(s.id);
      len += n;
      continue;
    }
    cur = { ids: [s.id], section: s.section };
    len = n;
    out.push(cur);
  }
  return out;
}

/** 임베딩에 넣을 글: [항목] 문장들 */
export function passageText(p: Passage, byId: Map<string, Sentence>): string {
  return `[${p.section}] ${p.ids.map((id) => byId.get(id)?.text || "").join(" ")}`.trim();
}

/**
 * 태그 검색 문장: 태그 이름·정의와 회사 쪽 표현만 쓴다.
 * 12/15 회귀에서 희망 직무 줄을 넣었더니 태그 10개의 검색 문장이 비슷해져 거의 같은 덩어리가 걸렸다 → 뺐다.
 */
export function tagQuery(tag: { name: string; definition: string; company_terms?: string[] }): string {
  const terms = (tag.company_terms || []).filter(Boolean);
  return [`필요한 역량: ${tag.name} — ${tag.definition}`, terms.length ? `회사 보고서 표현: ${terms.join(", ")}` : ""]
    .filter(Boolean)
    .join("\n");
}

// ───── int8 양자화와 코사인 ─────

export function toInt8(v: ArrayLike<number>): Int8Array {
  let max = 0;
  for (let i = 0; i < v.length; i++) max = Math.max(max, Math.abs(v[i]));
  const out = new Int8Array(v.length);
  if (!max) return out;
  for (let i = 0; i < v.length; i++) out[i] = Math.round((v[i] / max) * 127);
  return out;
}

export function normalize(v: ArrayLike<number>): Float32Array {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n) || 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
  return out;
}

/** q는 normalize한 검색 벡터, data의 row번째 int8 벡터와의 코사인 */
export function cosineAt(q: Float32Array, data: Int8Array, row: number, dim = q.length): number {
  let dot = 0;
  let nn = 0;
  const o = row * dim;
  for (let i = 0; i < dim; i++) {
    const x = data[o + i];
    dot += q[i] * x;
    nn += x * x;
  }
  return nn ? dot / Math.sqrt(nn) : 0;
}

// ───── 파일 형식: data/embeddings/<회사>.bin ─────
// "EMB1" + 머리 길이(uint32 LE) + 머리 JSON(UTF-8) + int8 벡터(덩어리 수 × dim)

export type IndexHeader = { model: string; dim: number; rcept_no: string; builtAt: string; passages: Passage[] };
export type EmbIndex = IndexHeader & { data: Int8Array };

const MAGIC = "EMB1";

export function encodeIndex(h: IndexHeader, vectors: Int8Array[]): Uint8Array {
  if (vectors.length !== h.passages.length) throw new Error("덩어리 수와 벡터 수가 다릅니다");
  const head = new TextEncoder().encode(JSON.stringify(h));
  const out = new Uint8Array(8 + head.length + vectors.length * h.dim);
  out.set(new TextEncoder().encode(MAGIC), 0);
  new DataView(out.buffer).setUint32(4, head.length, true);
  out.set(head, 8);
  let o = 8 + head.length;
  for (const v of vectors) {
    if (v.length !== h.dim) throw new Error("벡터 길이가 dim과 다릅니다");
    out.set(new Uint8Array(v.buffer, v.byteOffset, v.length), o);
    o += h.dim;
  }
  return out;
}

export function decodeIndex(buf: Uint8Array): EmbIndex {
  if (new TextDecoder().decode(buf.subarray(0, 4)) !== MAGIC) throw new Error("임베딩 파일 형식이 아닙니다");
  const len = new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getUint32(4, true);
  const h = JSON.parse(new TextDecoder().decode(buf.subarray(8, 8 + len))) as IndexHeader;
  const body = buf.subarray(8 + len);
  if (body.length !== h.passages.length * h.dim) throw new Error("임베딩 파일 길이가 맞지 않습니다");
  return { ...h, data: new Int8Array(body.buffer, body.byteOffset, body.length) };
}

// ───── 검색 ─────

export type Hit = { passage: number; score: number; ids: string[] };
export type TagHits = { tag: string; hits: Hit[] };

/** 덩어리에서 내용 없는 문장(표 안내·각주 목록)을 뺀 번호 */
export const contentIds = (p: Passage, byId: Map<string, Sentence>) => p.ids.filter((id) => byId.has(id) && !emptyContent(byId.get(id)!.text));

/** 검색에서 건너뛸 덩어리: 내용 없는 문장을 빼고 남은 글이 50자 미만 (예: "투자집행 현황은 다음과 같습니다", "* 관련 공시: …") */
export function skippable(p: Passage, byId: Map<string, Sentence>, min = PASSAGE_MIN_CHARS): boolean {
  return contentIds(p, byId).reduce((n, id) => n + plen(byId.get(id)!.text), 0) < min;
}

/**
 * 태그마다 코사인이 높은 덩어리 k개 (같은 점수면 앞 덩어리). byId를 주면 내용 없는 덩어리를 건너뛰고, 돌려주는 번호에서도 내용 없는 문장을 뺀다.
 * exclusive: 순위 1부터 k까지 태그 순서대로, 다른 태그가 이미 고른 덩어리는 건너뛰고 다음 순위를 넣는다.
 */
export function retrieve(
  index: Pick<EmbIndex, "passages" | "data" | "dim">,
  queries: { tag: string; vec: Float32Array }[],
  k = TOP_K,
  opts: { byId?: Map<string, Sentence>; exclusive?: boolean } = {},
): TagHits[] {
  const { byId, exclusive = false } = opts;
  const usable = index.passages.map((p) => !byId || !skippable(p, byId));
  const ranked = queries.map(({ vec }) =>
    index.passages
      .map((p, i) => ({ passage: i, score: cosineAt(vec, index.data, i, index.dim), ids: byId ? contentIds(p, byId) : p.ids }))
      .filter((h) => usable[h.passage])
      .sort((a, b) => b.score - a.score || a.passage - b.passage),
  );
  const round = (h: Hit) => ({ ...h, score: Math.round(h.score * 1000) / 1000 });
  if (!exclusive) return queries.map(({ tag }, qi) => ({ tag, hits: ranked[qi].slice(0, k).map(round) }));
  const used = new Set<number>();
  const out: TagHits[] = queries.map(({ tag }) => ({ tag, hits: [] }));
  for (let r = 0; r < k; r++)
    for (const [qi, list] of ranked.entries()) {
      const h = list.find((x) => !used.has(x.passage));
      if (!h) continue;
      used.add(h.passage);
      out[qi].hits.push(round(h));
    }
  return out;
}

/** 프롬프트에 보낼 덩어리: 항목 이름, 문맥(같은 항목의 바로 앞 문장, 번호 없이), 검색된 문장 */
export type RagBlock = { section: string; context?: string; sentences: Sentence[] };
export type RagGroup = { tag: string; blocks: RagBlock[] };

export function ragGroups(hits: TagHits[], sentences: Sentence[]): RagGroup[] {
  const pos = new Map(sentences.map((s, i) => [s.id, i]));
  const byId = new Map(sentences.map((s) => [s.id, s]));
  return hits.map((h) => ({
    tag: h.tag,
    blocks: h.hits
      .map((x): RagBlock | null => {
        const ss = x.ids.map((id) => byId.get(id)).filter((s): s is Sentence => !!s);
        if (!ss.length) return null;
        const prev = sentences[(pos.get(ss[0].id) ?? 0) - 1];
        const context = prev && prev.section === ss[0].section && !x.ids.includes(prev.id) && !emptyContent(prev.text) ? prev.text : undefined;
        return { section: ss[0].section, context, sentences: ss };
      })
      .filter((b): b is RagBlock => !!b),
  }));
}

/** 검색 결과 → 태그마다 허용 번호 (검증용) */
export function allowedIds(hits: TagHits[]): Map<string, Set<string>> {
  return new Map(hits.map((h) => [h.tag, new Set(h.hits.flatMap((x) => x.ids))]));
}
