// 고른 레포(최대 3개) → 파일 고르기 → 코드 블록(C-…)·README 문장(R-…)
import { z } from "zod";
import { GithubError, MAX_REPOS, repoEvidence, validUser } from "@/lib/github";

const Body = z.object({ user: z.string().refine(validUser), repos: z.array(z.string().max(140)).min(1).max(MAX_REPOS) });

export async function POST(req: Request) {
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ ok: false, error: "input", message: `레포는 1~${MAX_REPOS}개까지 고를 수 있습니다.` }, { status: 400 });
  try {
    const out = [];
    for (const r of body.data.repos) out.push(await repoEvidence(r, body.data.user));
    return Response.json({ ok: true, data: out });
  } catch (e) {
    const err = e instanceof GithubError ? e : new GithubError("api");
    return Response.json({ ok: false, error: err.code, message: err.message }, { status: err.code === "rate_limit" ? 429 : 502 });
  }
}
