// 프롬프트 원문은 prompts/*.txt를 그대로 읽어 쓴다.
// 템플릿 끝의 "---- 실행 예시 입력 ----" 부분은 형식 예시이므로 잘라 내고, 그 자리에 실제 입력을 붙인다.
// 12/15 주제 전환: 프롬프트 0~3(직무 태그·수요 근거·내 근거·이유)은 지웠고, 프롬프트 4(회사 사업 정리)만 남겼다.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const FILES = {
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

/** {S-id} [{page}쪽 · {section}] {text}. DART 원문은 쪽이 없어 항목만 쓴다. */
export function sentenceLine(s: { id: string; page: number; section: string; text: string }): string {
  const where = s.page ? `${s.page}쪽 · ${s.section}` : s.section;
  return `${s.id} [${where}] ${s.text}`;
}

/** 프롬프트 4: 회사 이름 + 번호 붙은 문장 목록 */
export function overviewPrompt(name: string, sentences: { id: string; page: number; section: string; text: string }[]): string {
  return build("overview", `회사: ${name}\n${sentences.map(sentenceLine).join("\n")}`);
}
