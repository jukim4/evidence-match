"use client";
// 서버 라우트 호출. 실패도 { ok:false, error, message }로 돌려준다.
export type ApiOk<T> = { ok: true; data: T };
export type ApiErr = { ok: false; error: string; message: string; retryAfter?: number }; // retryAfter: Gemini 분당 한도 대기 초
export type ApiResult<T> = ApiOk<T> | ApiErr;

async function call<T>(url: string, init?: RequestInit): Promise<ApiResult<T>> {
  try {
    const res = await fetch(url, init);
    const body = (await res.json().catch(() => null)) as ApiResult<T> | null;
    if (body && typeof body === "object" && "ok" in body) return body;
    return { ok: false, error: "http", message: `서버 응답을 읽지 못했습니다 (HTTP ${res.status}).` };
  } catch {
    return { ok: false, error: "network", message: "서버에 연결하지 못했습니다." };
  }
}

export const getJson = <T>(url: string) => call<T>(url);
export const postJson = <T>(url: string, body: unknown) =>
  call<T>(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** 브라우저 sha1 (태그 목록 해시, 근거 버전) */
export async function sha1(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
