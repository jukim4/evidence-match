/**
 * RAG 색인 만들기 (12/15). 사용자가 직접 실행한다: .env.local의 GEMINI_API_KEY로 Gemini 임베딩을 부른다.
 *   npm run build-embeddings                         이어서 하기 (지금 보고서의 색인이 이미 있는 회사는 건너뜀)
 *   npm run build-embeddings -- --only dart-00164779  그 회사만 (쉼표로 여러 곳)
 *   npm run build-embeddings -- --limit 20           아직 없는 회사 중 앞에서 20곳만
 *
 * 회사마다: 보고서 문장을 덩어리(같은 항목, 400자·4문장까지)로 묶고 → 100개씩 임베딩(RETRIEVAL_DOCUMENT, 768차원)
 *   → 벡터마다 int8로 줄여 data/embeddings/<id>.bin 저장 (한 곳 끝날 때마다 저장하므로 중간에 멈춰도 이어서 된다)
 * 분당 한도(429): Gemini가 알려 준 시간만큼 기다렸다가 같은 묶음부터 다시. 하루 한도: 멈춘다 → 다음 날 다시 실행.
 * 임베딩 호출은 서버의 하루 AI 한도(DAILY_LLM_CAP)에 세지 않는다.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { EMBED_BATCH, embedModel, embedTexts } from "../lib/gemini";
import { docPath, embeddingPath, usableIndex, type PoolEntry } from "../lib/pool";
import { decodeIndex, EMBED_DIM, encodeIndex, passagesOf, passageText, toInt8 } from "../lib/rag";
import type { CompanyDoc } from "../lib/types";
import { loadEnv } from "./env";

const ROOT = join(__dirname, "..");
const DATA = join(ROOT, "data");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MAX_WAITS_PER_BATCH = 10;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function hasIndex(id: string, rcept_no: string, sentences: number): boolean {
  const p = embeddingPath(DATA, id);
  if (!existsSync(p)) return false;
  try {
    return !!usableIndex(decodeIndex(new Uint8Array(readFileSync(p))), rcept_no, sentences);
  } catch {
    return false;
  }
}

class Stop extends Error {}

async function embedAll(texts: string[], log: (m: string) => void): Promise<Int8Array[]> {
  const out: Int8Array[] = [];
  for (let i = 0; i < texts.length; i += EMBED_BATCH) {
    const part = texts.slice(i, i + EMBED_BATCH);
    for (let wait = 0; ; wait++) {
      const r = await embedTexts(part, "RETRIEVAL_DOCUMENT", EMBED_DIM);
      if (r.ok) {
        out.push(...r.data.map(toInt8));
        break;
      }
      if (r.error === "rate" && r.retryAfter && wait < MAX_WAITS_PER_BATCH) {
        log(`    분당 한도: ${r.retryAfter}초 기다렸다가 다시 (${wait + 1}/${MAX_WAITS_PER_BATCH})`);
        await sleep((r.retryAfter + 1) * 1000);
        continue;
      }
      throw new Stop(r.message);
    }
  }
  return out;
}

async function main() {
  loadEnv(ROOT);
  if (!process.env.GEMINI_API_KEY) {
    console.error("[중단] .env.local에 GEMINI_API_KEY를 넣어 주세요.");
    process.exit(1);
  }
  const pool = JSON.parse(readFileSync(join(DATA, "pool.json"), "utf-8")).companies as PoolEntry[];
  const only = arg("only")?.split(",").map((s) => s.trim()).filter(Boolean);
  const limit = Number(arg("limit")) || Infinity;
  const targets = only ? pool.filter((e) => only.includes(e.companyId)) : pool;
  if (only && targets.length !== only.length) console.log(`(후보 풀에 없는 id는 건너뜀: ${only.filter((id) => !pool.some((e) => e.companyId === id)).join(", ")})`);
  const todo = targets.filter((e) => !hasIndex(e.companyId, e.rcept_no, e.sentences)).slice(0, limit);
  const already = targets.filter((e) => hasIndex(e.companyId, e.rcept_no, e.sentences)).length;
  mkdirSync(join(DATA, "embeddings"), { recursive: true });
  console.log(`모델 ${embedModel()} · ${EMBED_DIM}차원 · 대상 ${targets.length}곳 중 색인 있음 ${already}곳, 이번에 ${todo.length}곳`);

  const started = Date.now();
  let done = 0;
  let passages = 0;
  try {
    for (const [i, e] of todo.entries()) {
      const t0 = Date.now();
      const doc = JSON.parse(gunzipSync(readFileSync(docPath(DATA, e.companyId))).toString("utf-8")) as CompanyDoc;
      const byId = new Map(doc.sentences.map((s) => [s.id, s]));
      const ps = passagesOf(doc.sentences);
      const vecs = await embedAll(
        ps.map((p) => passageText(p, byId)),
        console.log,
      );
      const bin = encodeIndex({ model: embedModel(), dim: EMBED_DIM, rcept_no: doc.source.rcept_no, builtAt: new Date().toISOString(), passages: ps }, vecs);
      const out = embeddingPath(DATA, e.companyId);
      writeFileSync(out + ".tmp", bin);
      renameSync(out + ".tmp", out);
      done++;
      passages += ps.length;
      console.log(
        `[${already + i + 1}/${targets.length}] ${e.name}: 문장 ${doc.sentences.length}개 → 덩어리 ${ps.length}개, 요청 ${Math.ceil(ps.length / EMBED_BATCH)}번, ${((Date.now() - t0) / 1000).toFixed(1)}초`,
      );
    }
  } catch (err) {
    if (!(err instanceof Stop)) throw err;
    console.log(`\n[멈춤] ${err.message}`);
    console.log("이미 끝난 회사는 저장됐습니다. 한도가 풀린 뒤 같은 명령을 다시 실행하면 이어서 합니다.");
  }
  const left = targets.filter((e) => !hasIndex(e.companyId, e.rcept_no, e.sentences)).length;
  console.log(`\n이번 실행: ${done}곳, 덩어리 ${passages}개, ${((Date.now() - started) / 60000).toFixed(1)}분 · 남은 회사 ${left}곳 (색인이 없는 회사는 앱에서 v4로 처리)`);
  if (left) process.exitCode = 2;
}

main().catch((e) => {
  console.error("\n[중단]", e instanceof Error ? e.message : e);
  process.exit(1);
});
