// RAG 검색 문장 임베딩 (서버 전용). 같은 태그 검색 문장은 서버가 켜져 있는 동안 다시 부르지 않는다.
import { embedTexts, embedModel, type LlmResult } from "./gemini";
import { normalize, tagQuery } from "./rag";

const cache = new Map<string, Float32Array>();

export async function queryVectors(
  tags: { name: string; definition: string; company_terms?: string[] }[],
  dim: number,
): Promise<LlmResult<{ tag: string; vec: Float32Array }[]>> {
  const texts = tags.map((t) => tagQuery(t)); // 희망 직무는 넣지 않는다 (lib/rag.ts tagQuery)
  const key = (t: string) => `${embedModel()}|${dim}|${t}`;
  const missing = [...new Set(texts.filter((t) => !cache.has(key(t))))];
  if (missing.length) {
    const r = await embedTexts(missing, "RETRIEVAL_QUERY", dim, { countCap: true });
    if (!r.ok) return r;
    if (cache.size > 2000) cache.clear();
    missing.forEach((t, i) => cache.set(key(t), normalize(r.data[i])));
  }
  return { ok: true, data: tags.map((t, i) => ({ tag: t.name, vec: cache.get(key(texts[i]))! })), calls: missing.length ? 1 : 0 };
}
