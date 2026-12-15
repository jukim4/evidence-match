// GitHub 사용자명 → 공개 레포 목록
import { GithubError, GITHUB_MESSAGES, listRepos } from "@/lib/github";

export async function GET(req: Request) {
  const user = (new URL(req.url).searchParams.get("user") || "").trim();
  try {
    const repos = await listRepos(user);
    if (!repos.length) return Response.json({ ok: false, error: "no_repos", message: GITHUB_MESSAGES.no_repos }, { status: 404 });
    return Response.json({ ok: true, data: repos });
  } catch (e) {
    const err = e instanceof GithubError ? e : new GithubError("api");
    const status = { not_found: 404, no_repos: 404, repo_not_found: 404, rate_limit: 429, input: 400, network: 502, api: 502 }[err.code];
    return Response.json({ ok: false, error: err.code, message: err.message }, { status });
  }
}
