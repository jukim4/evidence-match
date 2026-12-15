// SPEC 13절 프롬프트. 원문은 prompts/*.txt를 그대로 읽어 쓰고, [입력] 자리는 13절 형식으로 채운다.
// 템플릿 끝의 "---- 실행 예시 입력 ----" 부분은 형식 예시이므로 잘라 내고, 그 자리에 실제 입력을 붙인다.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { z } from "zod";
import type { TagSetIn } from "./schemas";

const FILES = {
  tags: "0_직무태그_만들기.txt",
  directions: "1_회사방향_고르기_템플릿.txt", // v4: 색인이 없는 회사 (보고서 문장 2만 자에서 AI가 찾기)
  needsRag: "1_수요근거_판단_RAG_템플릿.txt", // v5: 색인이 있는 회사 (코드가 검색한 문장만 AI가 판단)
  evidence: "2_내근거_고르기_템플릿.txt",
  reason: "3_이유쓰기_템플릿.txt",
  overview: "4_회사사업_정리_템플릿.txt",
} as const;
export type PromptKind = keyof typeof FILES;

const EXAMPLE_MARK = "---- 실행 예시 입력 ----";
const cache = new Map<PromptKind, string>();

export function template(kind: PromptKind): string {
  let t = cache.get(kind);
  if (!t) {
    const raw = readFileSync(join(process.cwd(), "prompts", FILES[kind]), "utf-8").replace(/\r\n/g, "\n");
    const i = raw.indexOf(EXAMPLE_MARK);
    t = (i >= 0 ? raw.slice(0, i) : raw).trimEnd();
    cache.set(kind, t);
  }
  return t;
}

const build = (kind: PromptKind, input: string) => `${template(kind)}\n\n---- 입력 ----\n${input}\n`;

type TagSetInput = z.infer<typeof TagSetIn>;

/** 공통 머리: 희망 직무 다음 줄부터 태그 목록, 마지막에 직무 밖 */
export function head(ts: TagSetInput): string {
  return [
    `희망 직무: ${ts.job}`,
    ...ts.tags.map((t) => `- ${t.name}: ${t.definition}`),
    `- 직무 밖: ${ts.out_of_scope.definition}`,
  ].join("\n");
}

/** {S-id} [{page}쪽 · {section}] {text}. DART 원문은 쪽이 없어 항목만 쓴다. */
export function sentenceLine(s: { id: string; page: number; section: string; text: string }): string {
  const where = s.page ? `${s.page}쪽 · ${s.section}` : s.section;
  return `${s.id} [${where}] ${s.text}`;
}

export function tagsPrompt(job: string): string {
  return build("tags", `희망 직무: ${job}`);
}

export function directionsPrompt(ts: TagSetInput, sentences: { id: string; page: number; section: string; text: string }[]): string {
  return build("directions", `${head(ts)}\n\n${sentences.map(sentenceLine).join("\n")}`);
}

export function evidencePrompt(
  ts: TagSetInput,
  code: { id: string; code: string }[],
  readme: { id: string; text: string }[],
  essay: { id: string; text: string }[],
): string {
  const parts = [
    ...code.map((c) => `${c.id}\n${c.code}`),
    ...readme.map((r) => `${r.id} ${r.text}`),
    ...essay.map((e) => `${e.id} ${e.text}`),
  ];
  return build("evidence", `${head(ts)}\n\n${parts.join("\n")}`);
}

export type ReasonPair = {
  tag: string;
  company: { id: string; page: number; section: string; text: string };
  evidence: { id: string; kind: string; text: string };
  quote_words: string[];
};

/** 프롬프트 3 v3: 회사 1곳의 맞는 점 후보를 P-1, P-2 … 번호로 한 번에 보낸다 */
export function reasonsPrompt(job: string, pairs: ReasonPair[]): string {
  const items = pairs.map((a, i) => {
    const mine = a.evidence.kind === "코드" ? `${a.evidence.id}\n${a.evidence.text}` : `${a.evidence.id} ${a.evidence.text}`;
    return [`P-${i + 1}`, `공통 태그: ${a.tag}`, `회사: ${sentenceLine(a.company)}`, `지원자: ${mine}`, `quote_words: ${JSON.stringify(a.quote_words)}`].join("\n");
  });
  return build("reason", [`희망 직무: ${job}`, ...items].join("\n\n"));
}

/**
 * 프롬프트 1 v5.1: 태그마다 "## 태그" 아래에 검색된 덩어리를 붙인다.
 * 덩어리마다 [항목] 이름, (앞 문장) 문맥(번호 없음, 근거로 쓸 수 없음), 검색된 문장(번호 있음)
 */
export function needsRagPrompt(
  ts: TagSetInput,
  groups: { tag: string; blocks: { section: string; context?: string; sentences: { id: string; page: number; section: string; text: string }[] }[] }[],
): string {
  const block = (b: (typeof groups)[number]["blocks"][number]) =>
    [`[항목] ${b.section}`, ...(b.context ? [`(앞 문장) ${b.context}`] : []), ...b.sentences.map(sentenceLine)].join("\n");
  const body = groups.map((g) => [`## ${g.tag}`, ...(g.blocks.length ? g.blocks.map(block) : ["(검색된 문장 없음)"])].join("\n\n")).join("\n\n");
  return build("needsRag", `${head(ts)}\n\n${body}`);
}

/** 프롬프트 4: 회사 이름 + 번호 붙은 문장 목록 */
export function overviewPrompt(name: string, sentences: { id: string; page: number; section: string; text: string }[]): string {
  return build("overview", `회사: ${name}\n${sentences.map(sentenceLine).join("\n")}`);
}
