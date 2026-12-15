// 후보 풀 읽기 (서버 전용). scripts/build-pool.ts가 만든 data/pool.json과 data/companies/<id>.json.gz.
// 1차 거르기는 pool-text.json.gz(묶음 글, 소문자)만 메모리에 두고, 전체 문서는 고른 상위 회사만 읽는다.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { decodeIndex, EMBED_DIM, type EmbIndex } from "./rag";
import { embedModel } from "./gemini";
import type { CompanyDoc, CompanyScale, CompanyType, Region } from "./types";

export type PoolEntry = {
  companyId: string;
  name: string;
  type: CompanyType;
  typeBasis: string;
  scale?: CompanyScale;
  region?: Region | null;
  adres?: string;
  induty_code: string;
  report_nm: string;
  rcept_no: string;
  sentences: number;
  chunks: number;
};

const DATA = () => join(process.cwd(), "data");
let indexCache: Promise<PoolEntry[]> | null = null;

export function poolIndex(): Promise<PoolEntry[]> {
  if (!indexCache)
    indexCache = readFile(join(DATA(), "pool.json"), "utf-8")
      .then((t) => (JSON.parse(t).companies || []) as PoolEntry[])
      .catch(() => {
        indexCache = null;
        return [];
      });
  return indexCache;
}

export function docPath(dir: string, companyId: string) {
  return join(dir, "companies", `${companyId}.json.gz`);
}

export async function poolDoc(companyId: string): Promise<CompanyDoc> {
  if (!/^dart-\d{8}$/.test(companyId)) throw new Error("bad id");
  const buf = await readFile(docPath(DATA(), companyId));
  return JSON.parse(gunzipSync(buf).toString("utf-8")) as CompanyDoc;
}

/** 회사별 묶음 글(소문자). build-pool이 만든 pool-text.json.gz를 처음 한 번 읽어 둔다. */
let textCache: Promise<Map<string, string[]>> | null = null;
export function poolChunkTexts(): Promise<Map<string, string[]>> {
  if (!textCache)
    textCache = readFile(join(DATA(), "pool-text.json.gz"))
      .then((buf) => new Map(Object.entries(JSON.parse(gunzipSync(buf).toString("utf-8")) as Record<string, string[]>)))
      .catch(() => {
        textCache = null;
        return new Map<string, string[]>();
      });
  return textCache;
}

// ───── RAG 색인 (scripts/build-embeddings.ts가 만든 data/embeddings/<id>.bin) ─────

export const embeddingPath = (dir: string, companyId: string) => join(dir, "embeddings", `${companyId}.bin`);

/**
 * 지금 보고서(rcept_no)·모델·차원·문장 수와 맞는 색인만 돌려준다. 없거나 다르면 null (→ v4로 처리).
 * 문장 수: 전처리 규칙이 바뀌어 같은 보고서를 다시 받으면 문장 번호가 달라지므로, 덩어리가 덮는 문장 수가 문서와 같아야 한다.
 */
export function usableIndex(ix: EmbIndex | null, rcept_no: string, sentenceCount: number): EmbIndex | null {
  return ix &&
    ix.rcept_no === rcept_no &&
    ix.model === embedModel() &&
    ix.dim === EMBED_DIM &&
    ix.passages.reduce((n, p) => n + p.ids.length, 0) === sentenceCount
    ? ix
    : null;
}

const embCache = new Map<string, EmbIndex | null>();
export async function poolEmbedding(companyId: string, rcept_no: string, sentenceCount: number): Promise<EmbIndex | null> {
  if (!/^dart-\d{8}$/.test(companyId)) return null;
  if (!embCache.has(companyId)) {
    const ix = await readFile(embeddingPath(DATA(), companyId))
      .then((b) => decodeIndex(new Uint8Array(b)))
      .catch(() => null);
    if (embCache.size > 100) embCache.clear();
    if (ix) embCache.set(companyId, ix); // 없는 것은 기억하지 않는다 (색인 중에 생길 수 있으므로)
    else return null;
  }
  return usableIndex(embCache.get(companyId) ?? null, rcept_no, sentenceCount);
}

/** 화면에 보낼 후보 풀 문서: 쓸 수 있는 색인이 있으면 rag = true (→ 프롬프트 1 v5) */
export async function poolDocWithRag(companyId: string): Promise<CompanyDoc> {
  const doc = await poolDoc(companyId);
  return { ...doc, rag: !!(await poolEmbedding(companyId, doc.source.rcept_no, doc.sentences.length)) };
}
