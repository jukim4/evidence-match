// Gemini 호출부: zod 검증, 형식 오류 시 1회 재요청, 2회 실패 시 버림, 하루 한도. 실제 API 대신 모의 fetch를 쓴다.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { callJson, embedTexts, parse429, RATE_DAILY, resetUsage } from "@/lib/gemini";
import { z } from "zod";

// 호출부 시험용 스키마 (주제 전환 전 프롬프트 1·3 응답 모양을 그대로 둔다)
const DirectionsResponse = z.object({
  needs: z.array(z.object({ tag: z.string(), level: z.enum(["직접", "간접"]), ids: z.array(z.string()).default([]) })).default([]),
  out_of_scope_count: z.number().int().min(0).default(0),
});
const ReasonResponse = z.union([z.object({ weak: z.literal(true) }), z.object({ reason: z.string().min(1) })]);

const reply = (text: string, status = 200) =>
  new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status });

function mockFetch(responses: (() => Response)[]) {
  const calls: { url: string; body: unknown }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init?.body)) });
    const next = responses.shift();
    if (!next) throw new Error("no more responses");
    return next();
  }) as unknown as typeof fetch;
  return { f, calls };
}

const GOOD = JSON.stringify({
  needs: [{ tag: "마케팅 데이터 분석", level: "직접", ids: ["S-42"] }],
  out_of_scope_count: 2,
});

beforeEach(() => {
  process.env.GEMINI_API_KEY = "test-key";
  delete process.env.DAILY_LLM_CAP;
  resetUsage();
});
afterEach(() => {
  delete process.env.GEMINI_API_KEY;
});

describe("callJson", () => {
  it("형식이 맞으면 한 번에 통과", async () => {
    const { f, calls } = mockFetch([() => reply(GOOD)]);
    const r = await callJson("p", DirectionsResponse, f);
    expect(r.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toMatchObject({ generationConfig: { responseMimeType: "application/json", temperature: 0 } });
  });
  it("형식 오류면 1회 재요청 후 통과", async () => {
    const { f, calls } = mockFetch([() => reply('{"needs":"S-42"}'), () => reply(GOOD)]);
    const r = await callJson("p", DirectionsResponse, f);
    expect(r.ok).toBe(true);
    expect(calls).toHaveLength(2);
  });
  it("2회 모두 형식 오류면 버린다 (format)", async () => {
    const { f, calls } = mockFetch([() => reply("JSON 아님"), () => reply('{"needs":[{"tag":"x","level":"모름","ids":["S-1"]}]}')]);
    const r = await callJson("p", DirectionsResponse, f);
    expect(r).toMatchObject({ ok: false, error: "format" });
    expect(calls).toHaveLength(2);
  });
  it("```json 코드 펜스는 벗겨서 읽는다", async () => {
    const { f } = mockFetch([() => reply("```json\n" + GOOD + "\n```")]);
    expect((await callJson("p", DirectionsResponse, f)).ok).toBe(true);
  });
  it("weak 또는 reason만 받는다", async () => {
    const { f } = mockFetch([() => reply('{"weak":true}'), () => reply('{"reason":"이유"}'), () => reply('{"weak":false}'), () => reply("{}")]);
    expect(await callJson("p", ReasonResponse, f)).toMatchObject({ ok: true, data: { weak: true } });
    expect(await callJson("p", ReasonResponse, f)).toMatchObject({ ok: true, data: { reason: "이유" } });
    expect(await callJson("p", ReasonResponse, f)).toMatchObject({ ok: false, error: "format" });
  });
  it("하루 한도를 넘으면 호출하지 않는다", async () => {
    process.env.DAILY_LLM_CAP = "3";
    resetUsage(3);
    const { f, calls } = mockFetch([() => reply(GOOD)]);
    expect(await callJson("p", DirectionsResponse, f)).toMatchObject({ ok: false, error: "cap" });
    expect(calls).toHaveLength(0);
  });
  it("재요청도 한도에 포함한다", async () => {
    process.env.DAILY_LLM_CAP = "1";
    const { f, calls } = mockFetch([() => reply("x"), () => reply(GOOD)]);
    expect(await callJson("p", DirectionsResponse, f)).toMatchObject({ ok: false, error: "cap" });
    expect(calls).toHaveLength(1);
  });
  it("키가 없으면 config 오류", async () => {
    delete process.env.GEMINI_API_KEY;
    expect(await callJson("p", DirectionsResponse)).toMatchObject({ ok: false, error: "config" });
  });
  it("429는 rate 오류로 바로 돌려준다 (서버는 기다리지 않음), 대기 시간이 없으면 30초", async () => {
    const { f, calls } = mockFetch([() => new Response("{}", { status: 429 })]);
    expect(await callJson("p", DirectionsResponse, f)).toMatchObject({ ok: false, error: "rate", retryAfter: 30 });
    expect(calls).toHaveLength(1);
  });
  it("분당 한도 429는 RetryInfo의 대기 시간을, 하루 한도는 대기 시간 없이 돌려준다", async () => {
    const minute = JSON.stringify({
      error: {
        code: 429,
        message: "Quota exceeded. Please retry in 37.2s.",
        details: [
          { "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaId: "GenerateRequestsPerMinutePerProjectPerModel-FreeTier" }] },
          { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "37s" },
        ],
      },
    });
    const day = JSON.stringify({
      error: { code: 429, details: [{ violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" }] }, { retryDelay: "20s" }] },
    });
    expect(parse429(minute)).toEqual({ daily: false, retryAfter: 37 });
    expect(parse429(JSON.stringify({ error: { message: "Please retry in 12.5s." } }))).toEqual({ daily: false, retryAfter: 13 });
    expect(parse429(day).daily).toBe(true);
    const { f } = mockFetch([() => new Response(minute, { status: 429 }), () => new Response(day, { status: 429 })]);
    expect(await callJson("p", DirectionsResponse, f)).toMatchObject({ ok: false, error: "rate", retryAfter: 37 });
    const r = await callJson("p", DirectionsResponse, f);
    expect(r).toMatchObject({ ok: false, error: "rate", message: RATE_DAILY });
    expect(r.ok === false && r.retryAfter).toBeFalsy();
  });
});

describe("embedTexts (RAG 임베딩)", () => {
  const vec = (n: number) => Array.from({ length: 4 }, (_, i) => n + i);
  it("batchEmbedContents로 한 번에 보내고 작업 종류·차원을 넣는다", async () => {
    const calls: { url: string; body: { requests: { taskType: string; outputDimensionality: number; content: { parts: { text: string }[] } }[] } }[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ embeddings: [{ values: vec(1) }, { values: vec(2) }] }));
    }) as unknown as typeof fetch;
    const r = await embedTexts(["가", "나"], "RETRIEVAL_DOCUMENT", 4, { f });
    expect(r).toMatchObject({ ok: true, data: [vec(1), vec(2)] });
    expect(calls[0].url).toContain(":batchEmbedContents");
    expect(calls[0].body.requests.map((x) => [x.taskType, x.outputDimensionality, x.content.parts[0].text])).toEqual([
      ["RETRIEVAL_DOCUMENT", 4, "가"],
      ["RETRIEVAL_DOCUMENT", 4, "나"],
    ]);
  });
  it("개수·차원이 맞지 않으면 format, 429는 rate", async () => {
    const bad = (async () => new Response(JSON.stringify({ embeddings: [{ values: [1, 2] }] }))) as unknown as typeof fetch;
    expect(await embedTexts(["가", "나"], "RETRIEVAL_QUERY", 4, { f: bad })).toMatchObject({ ok: false, error: "format" });
    const rate = (async () => new Response("{}", { status: 429 })) as unknown as typeof fetch;
    expect(await embedTexts(["가"], "RETRIEVAL_QUERY", 4, { f: rate })).toMatchObject({ ok: false, error: "rate" });
  });
  it("서버 라우트에서 부를 때만 하루 한도에 센다", async () => {
    process.env.DAILY_LLM_CAP = "1";
    resetUsage(1);
    const f = (async () => new Response(JSON.stringify({ embeddings: [{ values: vec(1) }] }))) as unknown as typeof fetch;
    expect(await embedTexts(["가"], "RETRIEVAL_QUERY", 4, { f, countCap: true })).toMatchObject({ ok: false, error: "cap" });
    expect(await embedTexts(["가"], "RETRIEVAL_QUERY", 4, { f })).toMatchObject({ ok: true });
  });
});
