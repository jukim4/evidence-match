// Gemini 호출 (서버 전용). 키는 서버 환경변수에만 둔다.
// - 응답이 스키마에 맞지 않으면 1회 재요청, 그래도 틀리면 버린다.
// - DAILY_LLM_CAP(기본 300)을 넘으면 호출하지 않는다.
//   호출 수는 서버 메모리에 센다. 서버가 다시 시작되면 0부터 다시 센다 (알려진 제한).
import type { ZodType } from "zod";

export type LlmError = "config" | "cap" | "format" | "rate" | "api";
/** retryAfter: 분당 한도(429)일 때 Gemini가 알려 준 대기 초. 하루 한도면 없다 (기다려도 풀리지 않으므로) */
export type LlmResult<T> =
  | { ok: true; data: T; calls: number }
  | { ok: false; error: LlmError; message: string; calls: number; retryAfter?: number };

export const MESSAGES: Record<LlmError, string> = {
  config: "서버에 GEMINI_API_KEY가 설정되지 않았습니다.",
  cap: "오늘 분석 한도 초과: 저장된 결과만 보여 줍니다.",
  format: "AI 응답 형식이 두 번 연속 맞지 않아 이 요청은 건너뛰었습니다.",
  rate: "Gemini 요청 한도에 걸렸습니다. 잠시 후 다시 시도해 주세요.",
  api: "AI 호출에 실패했습니다.",
};

const counter = { day: "", count: 0 };
const today = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10); // 한국 날짜

export function dailyCap(): number {
  const n = Number(process.env.DAILY_LLM_CAP);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 300;
}

export function usage() {
  if (counter.day !== today()) Object.assign(counter, { day: today(), count: 0 });
  return { day: counter.day, count: counter.count, cap: dailyCap() };
}

/** 테스트용: 하루 호출 수 초기화 */
export function resetUsage(count = 0) {
  Object.assign(counter, { day: today(), count });
}

function takeCall(): boolean {
  const u = usage();
  if (u.count >= u.cap) return false;
  counter.count++;
  return true;
}

export function parseJsonText(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  return JSON.parse(t);
}

type Fetch = typeof fetch;

export const RATE_DAILY = "Gemini 하루 요청 한도를 다 썼습니다. 내일 다시 시도하거나 AI Studio에서 한도를 확인해 주세요.";
export const RATE_WAIT_DEFAULT = 30; // 429에 대기 시간이 없을 때 (초)

/**
 * 429 본문 읽기 (12/15 한도 대책 A). Gemini는 details에 QuotaFailure(어떤 한도인지)와 RetryInfo(대기 시간)를 넣는다.
 * quotaId에 PerDay가 있으면 하루 한도 → 기다려도 소용없으므로 retryAfter 없이 돌려준다.
 */
export function parse429(body: string): { daily: boolean; retryAfter: number } {
  let daily = false;
  let wait = 0;
  try {
    const j = JSON.parse(body) as { error?: { message?: string; details?: { violations?: { quotaId?: string }[]; retryDelay?: string }[] } };
    for (const d of j.error?.details || []) {
      if (d.violations?.some((v) => /PerDay/i.test(v.quotaId || ""))) daily = true;
      const m = /^([\d.]+)s$/.exec(d.retryDelay || "");
      if (m) wait = Math.max(wait, Number(m[1]));
    }
    const m = /retry in ([\d.]+)\s*s/i.exec(j.error?.message || "");
    if (!wait && m) wait = Number(m[1]);
  } catch {
    /* 본문이 JSON이 아님 */
  }
  return { daily, retryAfter: Math.ceil(wait || RATE_WAIT_DEFAULT) };
}

function rateError(body: string, calls: number): { ok: false; error: "rate"; message: string; calls: number; retryAfter?: number } {
  const r = parse429(body);
  return r.daily
    ? { ok: false, error: "rate", message: RATE_DAILY, calls }
    : { ok: false, error: "rate", message: `Gemini 분당 요청 한도에 걸렸습니다. ${r.retryAfter}초 뒤 다시 시도합니다.`, calls, retryAfter: r.retryAfter };
}

async function once(prompt: string, f: Fetch): Promise<{ status: number; text?: string; errorBody?: string }> {
  const model = process.env.GEMINI_MODEL || "gemini-3.5-flash";
  const res = await f(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY as string },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: "application/json", temperature: 0 },
    }),
  });
  if (!res.ok) return { status: res.status, errorBody: await res.text().catch(() => "") };
  const body = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
  const text = (body.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
  return { status: res.status, text };
}

/** 프롬프트 1개를 독립된 요청으로 보낸다 (이전 호출 내용을 섞지 않음). */
export async function callJson<T>(prompt: string, schema: ZodType<T>, f: Fetch = fetch): Promise<LlmResult<T>> {
  if (!process.env.GEMINI_API_KEY) return { ok: false, error: "config", message: MESSAGES.config, calls: 0 };
  let calls = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!takeCall()) return { ok: false, error: "cap", message: MESSAGES.cap, calls };
    calls++;
    let r: { status: number; text?: string; errorBody?: string };
    try {
      r = await once(prompt, f);
    } catch {
      return { ok: false, error: "api", message: MESSAGES.api, calls };
    }
    if (r.status === 429) return rateError(r.errorBody || "", calls);
    if (r.status >= 400 || r.text === undefined) return { ok: false, error: "api", message: `${MESSAGES.api} (HTTP ${r.status})`, calls };
    try {
      const parsed = schema.safeParse(parseJsonText(r.text));
      if (parsed.success) return { ok: true, data: parsed.data, calls };
    } catch {
      /* JSON이 아님 → 재요청 */
    }
  }
  return { ok: false, error: "format", message: MESSAGES.format, calls };
}

export function toResponse<T>(r: LlmResult<T>): Response {
  if (r.ok) return Response.json({ ok: true, data: r.data, usage: usage() });
  const status = { config: 500, cap: 429, format: 502, rate: 503, api: 502 }[r.error];
  return Response.json({ ok: false, error: r.error, message: r.message, retryAfter: r.retryAfter, usage: usage() }, { status });
}

const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));

/** 스크립트용 (서버 라우트에서는 쓰지 않음): 분당 한도면 알려 준 시간만큼 기다렸다가 다시 부른다 */
export async function withRateWait<T>(call: () => Promise<LlmResult<T>>, maxWaits = 5, log: (m: string) => void = console.log): Promise<LlmResult<T>> {
  for (let i = 0; ; i++) {
    const r = await call();
    if (r.ok || r.error !== "rate" || !r.retryAfter || i >= maxWaits) return r;
    log(`  (분당 한도: ${r.retryAfter}초 기다렸다가 다시 시도 ${i + 1}/${maxWaits})`);
    await sleep((r.retryAfter + 1) * 1000);
  }
}

// ───── 임베딩 (RAG 검색용) ─────
// 모델: GEMINI_EMBED_MODEL (기본 gemini-embedding-001), 차원 768.
// 768차원은 정규화되어 나오지 않으므로 받은 쪽(lib/rag.ts normalize/toInt8)에서 크기를 맞춘다.

export type EmbedTask = "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY";
export const EMBED_BATCH = 100;
export const embedModel = () => process.env.GEMINI_EMBED_MODEL || "gemini-embedding-001";

/**
 * 글 여러 개를 한 번에 임베딩 (batchEmbedContents, 100개까지).
 * countCap: 서버 라우트에서 부를 때 하루 호출 한도(DAILY_LLM_CAP)에 센다. 색인 스크립트는 세지 않는다.
 */
export async function embedTexts(texts: string[], task: EmbedTask, dim: number, opts: { countCap?: boolean; f?: Fetch } = {}): Promise<LlmResult<number[][]>> {
  if (!process.env.GEMINI_API_KEY) return { ok: false, error: "config", message: MESSAGES.config, calls: 0 };
  if (texts.length > EMBED_BATCH) throw new Error(`임베딩은 한 번에 ${EMBED_BATCH}개까지`);
  if (opts.countCap && !takeCall()) return { ok: false, error: "cap", message: MESSAGES.cap, calls: 0 };
  const model = embedModel();
  let res: Response;
  try {
    res = await (opts.f || fetch)(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:batchEmbedContents`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY as string },
      body: JSON.stringify({
        requests: texts.map((text) => ({ model: `models/${model}`, content: { parts: [{ text }] }, taskType: task, outputDimensionality: dim })),
      }),
    });
  } catch {
    return { ok: false, error: "api", message: MESSAGES.api, calls: 1 };
  }
  if (res.status === 429) return rateError(await res.text().catch(() => ""), 1);
  if (!res.ok) return { ok: false, error: "api", message: `임베딩 호출 실패 (HTTP ${res.status}) ${(await res.text().catch(() => "")).slice(0, 200)}`, calls: 1 };
  const body = (await res.json().catch(() => null)) as { embeddings?: { values?: number[] }[] } | null;
  const vecs = (body?.embeddings || []).map((e) => e.values || []);
  if (vecs.length !== texts.length || vecs.some((v) => v.length !== dim))
    return { ok: false, error: "format", message: `임베딩 응답 형식이 맞지 않습니다 (받은 ${vecs.length}개, 차원 ${vecs[0]?.length ?? 0}).`, calls: 1 };
  return { ok: true, data: vecs, calls: 1 };
}
