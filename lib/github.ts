// GitHub REST API 연동 (서버 전용). GITHUB_TOKEN이 있으면 시간당 한도가 늘어난다.
// 파일 내용은 raw.githubusercontent.com에서 받아 API 한도를 아낀다.
import { codeBlocks, keepFile, walkOrder, type RepoFile } from "./preprocess";
import type { CodeEvidence, ReadmeEvidence } from "./types";

const GH = "https://api.github.com";
export const MAX_REPOS = 3;
const MAX_FILES = 60;
const MAX_FILE_BYTES = 300_000;
const MAX_TOTAL_BYTES = 600_000;
const MAX_TEAM_COMMITS = 10;

export const GITHUB_MESSAGES = {
  not_found: "GitHub에서 이 사용자를 찾을 수 없습니다. 이미 불러온 데이터는 그대로 둡니다.",
  no_repos: "이 사용자의 공개 레포가 0개입니다. 이미 불러온 데이터는 그대로 둡니다.",
  rate_limit: "GitHub 시간당 조회 한도를 넘었습니다. 잠시 후 다시 시도해 주세요. 이미 불러온 데이터는 그대로 둡니다.",
  repo_not_found: "레포를 찾을 수 없습니다.",
  network: "GitHub에 연결하지 못했습니다.",
  api: "GitHub 조회에 실패했습니다.",
  input: "GitHub 사용자명이 올바르지 않습니다.",
} as const;
export type GithubCode = keyof typeof GITHUB_MESSAGES;

export class GithubError extends Error {
  constructor(public code: GithubCode) {
    super(GITHUB_MESSAGES[code]);
  }
}

export const validUser = (u: string) => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(u);

function headers(): HeadersInit {
  const h: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "evidence-match-app",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (process.env.GITHUB_TOKEN) h.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  return h;
}

async function gh<T>(path: string, notFound: GithubCode = "not_found"): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${GH}${path}`, { headers: headers(), cache: "no-store" });
  } catch {
    throw new GithubError("network");
  }
  if (res.status === 404) throw new GithubError(notFound);
  if (res.status === 429 || (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0")) throw new GithubError("rate_limit");
  if (!res.ok) throw new GithubError("api");
  return (await res.json()) as T;
}

export type RepoInfo = { name: string; full_name: string; owner: string; language: string | null; description: string | null; updated_at: string; fork: boolean };

export async function listRepos(user: string): Promise<RepoInfo[]> {
  if (!validUser(user)) throw new GithubError("input");
  const rows = await gh<
    { name: string; full_name: string; owner: { login: string }; language: string | null; description: string | null; updated_at: string; fork: boolean }[]
  >(`/users/${encodeURIComponent(user)}/repos?per_page=100&sort=updated&type=owner`);
  return rows.map((r) => ({
    name: r.name,
    full_name: r.full_name,
    owner: r.owner.login,
    language: r.language,
    description: r.description,
    updated_at: r.updated_at,
    fork: r.fork,
  }));
}

export type RepoEvidence = {
  name: string;
  full_name: string;
  branch: string;
  team: boolean;
  files: number;
  skippedFiles: number;
  blocks: CodeEvidence[];
  readme: ReadmeEvidence[];
};

/** 팀 레포(기여자 2명 이상)는 이 사용자의 최근 커밋이 바꾼 파일만 남긴다 */
async function userModifiedFiles(fullName: string, user: string): Promise<Set<string> | null> {
  const contributors = await gh<unknown[]>(`/repos/${fullName}/contributors?per_page=2`, "repo_not_found").catch((e) => {
    if (e instanceof GithubError && e.code === "rate_limit") throw e;
    return [];
  });
  if (!Array.isArray(contributors) || contributors.length < 2) return null;
  const commits = await gh<{ sha: string }[]>(`/repos/${fullName}/commits?author=${encodeURIComponent(user)}&per_page=${MAX_TEAM_COMMITS}`, "repo_not_found");
  const files = new Set<string>();
  for (const c of commits) {
    const d = await gh<{ files?: { filename: string }[] }>(`/repos/${fullName}/commits/${c.sha}`, "repo_not_found");
    for (const f of d.files || []) files.add(f.filename);
  }
  return files;
}

async function mapLimit<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k]);
      }
    }),
  );
  return out;
}

export async function repoEvidence(fullName: string, user: string): Promise<RepoEvidence> {
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(fullName)) throw new GithubError("repo_not_found");
  const repo = await gh<{ name: string; default_branch: string }>(`/repos/${fullName}`, "repo_not_found");
  const tree = await gh<{ tree: { path: string; type: string; size?: number }[] }>(
    `/repos/${fullName}/git/trees/${encodeURIComponent(repo.default_branch)}?recursive=1`,
    "repo_not_found",
  );
  const mine = await userModifiedFiles(fullName, user);
  const cands = tree.tree
    .filter((t) => t.type === "blob" && keepFile(t.path) && (t.size ?? 0) <= MAX_FILE_BYTES)
    .filter((t) => !mine || mine.has(t.path))
    .sort((a, b) => walkOrder(a.path, b.path));
  const picked: typeof cands = [];
  let total = 0;
  for (const t of cands) {
    if (picked.length >= MAX_FILES || total + (t.size ?? 0) > MAX_TOTAL_BYTES) continue;
    picked.push(t);
    total += t.size ?? 0;
  }
  const files: RepoFile[] = (
    await mapLimit(picked, 6, async (t) => {
      const url = `https://raw.githubusercontent.com/${fullName}/${encodeURIComponent(repo.default_branch)}/${t.path.split("/").map(encodeURIComponent).join("/")}`;
      try {
        const res = await fetch(url, { cache: "no-store" });
        return res.ok ? { path: t.path, content: await res.text() } : null;
      } catch {
        return null;
      }
    })
  ).filter((f): f is RepoFile => !!f);
  const { blocks, readme } = codeBlocks(repo.name, files);
  return {
    name: repo.name,
    full_name: fullName,
    branch: repo.default_branch,
    team: !!mine,
    files: files.length,
    skippedFiles: cands.length - picked.length,
    blocks,
    readme,
  };
}
