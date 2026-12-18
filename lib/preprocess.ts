// SPEC 5절 전처리. 참고 구현 tools/preprocess.py의 규칙을 그대로 옮겼다.
// 직무와 무관하게 누구에게나 같은 결과를 낸다. Python과 결과를 맞추기 위해
// 공백·숫자·글자 수를 Python 기준(str.isspace, str.isdigit, 코드포인트 길이)으로 센다.
import type { CompanyDoc, Sentence } from "./types";

export const CHUNK = 8000;

// Python str.isspace / re \s 와 같은 공백 집합
const WS = "\\t\\n\\x0b\\x0c\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
// Python str.isdigit 중 isdecimal(\p{Nd})이 아닌 글자 (①, ², ⑴ 등)
const NON_DECIMAL_DIGITS =
  "\\u{b2}-\\u{b3}\\u{b9}\\u{1369}-\\u{1371}\\u{19da}\\u{2070}\\u{2074}-\\u{2079}\\u{2080}-\\u{2089}\\u{2460}-\\u{2468}\\u{2474}-\\u{247c}\\u{2488}-\\u{2490}\\u{24ea}\\u{24f5}-\\u{24fd}\\u{24ff}\\u{2776}-\\u{277e}\\u{2780}-\\u{2788}\\u{278a}-\\u{2792}\\u{10a40}-\\u{10a43}\\u{10e60}-\\u{10e68}\\u{11052}-\\u{1105a}\\u{1f100}-\\u{1f10a}";

const RE_WS_RUN = new RegExp(`[${WS}]+`, "gu");
const RE_SPLIT = new RegExp(
  `(?<=[다요음함됨임])\\.[${WS}]+|[${WS}]*[•ㆍ▪■◦][${WS}]*|[${WS}](?=[①-⑩][${WS}])`,
  "u",
);
const RE_NOTE = new RegExp(`^[${WS}]*(※|\\(\\*+\\)|\\(주\\p{Nd}*\\))`, "u");
const RE_DIGIT = new RegExp(`[\\p{Nd}${NON_DECIMAL_DIGITS}]`, "gu");
export const RE_HEAD = new RegExp(
  `^[${WS}]*(\\p{Nd}{1,2}\\.[${WS}]|[가-하]\\.[${WS}]|\\(\\p{Nd}{1,2}\\)[${WS}]?|\\([가-하]\\)[${WS}]?|[①-⑩]|Part\\.?[${WS}]*\\p{Nd})[${WS}]*[^${WS}]`,
  "u",
);
const RE_ONE_WS = new RegExp(`^[${WS}]$`, "u");
const WS_SET = new Set(Array.from({ length: 0x3001 }, (_, i) => String.fromCodePoint(i)).filter((c) => RE_ONE_WS.test(c)));

/** 코드포인트 기준 길이 (Python len) */
export const plen = (s: string) => [...s].length;

/** Python str.strip(chars). chars를 주지 않으면 공백을 벗긴다. */
export function pyStrip(s: string, chars?: string, side: "both" | "left" = "both"): string {
  const set = chars === undefined ? WS_SET : new Set([...chars]);
  const a = [...s];
  let i = 0;
  let j = a.length;
  while (i < j && set.has(a[i])) i++;
  if (side === "both") while (j > i && set.has(a[j - 1])) j--;
  return a.slice(i, j).join("");
}

/** 문장 나누기: 다. 요. 음. 함. 됨. 임. 뒤, 글머리표 앞뒤, 원문자 앞 */
export function splitSentences(text: string): string[] {
  const t = pyStrip(text.replace(RE_WS_RUN, " "));
  return t
    .split(RE_SPLIT)
    .filter((p) => p && pyStrip(p))
    .map((p) => pyStrip(p, " -·"));
}

/** 노이즈 판정. 버릴 이유를 돌려주고, 남길 문장이면 null */
export function noisy(s: string): string | null {
  const n = plen(s);
  if (n < 15) return "짧음";
  if (RE_NOTE.test(s)) return "주석";
  if (s.includes("(단위") || s.includes("단위 :")) return "표 조각";
  let hangul = 0;
  for (const ch of s) if (ch >= "가" && ch <= "힣") hangul++;
  if (hangul / Math.max(1, n) < 0.3) return "표 조각";
  const digits = (s.match(RE_DIGIT) || []).length;
  if (digits / Math.max(1, n) > 0.25) return "숫자 위주";
  return null;
}

/**
 * 내용 없는 문장 (12/15 추가, Python 참고 구현에는 없음 → noisy와 따로 둔다).
 * - 표 안내: "…은 다음과 같습니다"로 끝나는 60자 미만 문장 (뒤의 표는 전처리에서 빠지므로 안내만 남는다)
 * - 각주·목록: "*"로 시작 ("※"는 noisy의 주석 규칙이 이미 뺀다)
 * 길이만으로 버리지는 않는다: 50자 미만 문장을 모두 빼면 후보 풀 문장 96,787개 중 17,834개(18%)가 빠지고,
 * "중앙연구소는 개발 1~4팀…으로 이루어져 있습니다" 같은 내용 있는 문장도 사라진다. 길이 규칙은 RAG 검색에서 덩어리 단위로만 쓴다.
 */
export const TABLE_LEAD_MAX = 60;
export function emptyContent(s: string): string | null {
  const t = s.trim();
  if (/^\*/.test(t)) return "각주·목록";
  if (plen(t) < TABLE_LEAD_MAX && /(다음과|아래와)\s*같(습니다|다)\.?$/.test(t)) return "표 안내";
  return null;
}

/** 8,000자를 넘지 않게 순서대로 묶는다 */
export function chunkSentences(sents: { id: string; text: string }[], limit = CHUNK): string[][] {
  const chunks: string[][] = [];
  let cur: string[] = [];
  let size = 0;
  for (const s of sents) {
    const n = plen(s.text);
    if (cur.length && size + n > limit) {
      chunks.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(s.id);
    size += n;
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

// ───────────── 회사 자료 (DART XML에서 뽑은 "사업의 내용") ─────────────

export type DartPart = { title: string; paras: string[]; tables: number; skip?: boolean };

/** "II. 사업의 내용" 하위 항목들을 번호 붙은 문장으로 만든다. "위험관리 및 파생거래" 항목은 통째로 뺀다. */
export function companyFromParts(parts: DartPart[]): Pick<CompanyDoc, "sentences" | "chunks" | "dropped"> {
  const sentences: Sentence[] = [];
  const dropped: Record<string, number> = {};
  const add = (k: string, n = 1) => (dropped[k] = (dropped[k] || 0) + n);
  for (const part of parts) {
    let section = part.title;
    const skip = part.skip ?? /위험관리/.test(part.title);
    if (part.tables) add("표", part.tables);
    for (const para of part.paras) {
      const p = pyStrip(para);
      if (!p) continue;
      if (RE_HEAD.test(p) && plen(p) < 45) {
        section = p; // 문단처럼 들어간 소제목 (가. 나. (1) 등)
        continue;
      }
      for (const s of splitSentences(p)) {
        const why = noisy(s) ?? emptyContent(s);
        if (why || skip) add(skip && !why ? "DART 위험관리 항목" : (why as string));
        else sentences.push({ id: `S-${sentences.length + 1}`, page: 0, section, text: s });
      }
    }
  }
  return { sentences, chunks: chunkSentences(sentences), dropped };
}
