// SPEC 12절 2단계: lib/preprocess.ts가 tools/preprocess.py와 같은 결과를 내는지 비교한다.
// 정답은 tests/golden/gen.py(파이썬 참고 구현)로 만든 파일과 tests/fixtures의 전처리 결과.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import {
  chunkSentences,
  codeBlocks,
  companyFromParts,
  essaySentences,
  keepFile,
  noisy,
  plen,
  RE_HEAD,
  splitSentences,
  walkOrder,
} from "@/lib/preprocess";
import type { CodeEvidence, ReadmeEvidence } from "@/lib/types";

const FIX = join(__dirname, "fixtures");
const read = (p: string) => JSON.parse(readFileSync(p, "utf-8"));

type Case = { input: string; split: string[]; noisy: (string | null)[]; head: boolean };
const cases: Case[] = read(join(__dirname, "golden", "text_cases.json"));

describe("문장 나누기·노이즈 판정이 Python과 같다", () => {
  it(`${cases.length}개 입력 모두 같은 결과`, () => {
    for (const c of cases) {
      const parts = splitSentences(c.input);
      expect(parts, c.input).toEqual(c.split);
      expect(parts.map(noisy), c.input).toEqual(c.noisy);
      expect(RE_HEAD.test(c.input) && plen(c.input) < 45, c.input).toBe(c.head);
    }
  });
});

describe("묶음 나누기가 fixture와 같다 (8,000자 이하)", () => {
  for (const name of ["sk_hynix.json", "fsi.json"]) {
    it(name, () => {
      const d = read(join(FIX, "companies", name));
      const chunks = chunkSentences(d.sentences);
      expect(chunks).toEqual(d.chunks);
      const byId = new Map(d.sentences.map((s: { id: string; text: string }) => [s.id, s.text]));
      for (const ch of chunks) expect(ch.reduce((n, id) => n + plen(byId.get(id) as string), 0)).toBeLessThanOrEqual(8000);
    });
  }
});

function loadRepo(dir: string) {
  const files: { path: string; content: string }[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else files.push({ path: relative(dir, p).split(sep).join("/"), content: readFileSync(p, "utf-8") });
    }
  };
  walk(dir);
  return files;
}

describe("지원자 전처리가 Python 결과(preprocessed.json)와 같다", () => {
  const expected = read(join(FIX, "applicant", "preprocessed.json"));
  const reposDir = join(FIX, "applicant", "repos");
  const repos = readdirSync(reposDir).sort();
  const blocks: CodeEvidence[] = [];
  const readme: ReadmeEvidence[] = [];
  for (const r of repos) {
    const out = codeBlocks(r, loadRepo(join(reposDir, r)));
    blocks.push(...out.blocks);
    readme.push(...out.readme);
  }
  it("코드 블록", () => {
    expect(blocks.map((b) => ({ id: b.id, code: b.code }))).toEqual(expected.code_blocks);
  });
  it("README 문장", () => {
    expect(readme.map((r) => ({ id: r.id, text: r.text }))).toEqual(expected.readme);
  });
  it("자기소개서 문장", () => {
    const essay = essaySentences(readFileSync(join(FIX, "applicant", "자기소개서.txt"), "utf-8"));
    expect(essay.map((e) => ({ id: e.id, text: e.text }))).toEqual(expected.essay);
  });
});

describe("파일 고르기 규칙", () => {
  it("빌드·의존성 폴더, 이미지·lock·csv·pdf·zip 제외", () => {
    expect(keepFile("src/main.py")).toBe(true);
    expect(keepFile("node_modules/a/index.js")).toBe(false);
    expect(keepFile("web/.next/server.js")).toBe(false);
    expect(keepFile("docs/logo.PNG")).toBe(false);
    expect(keepFile("package-lock.json")).toBe(false);
    expect(keepFile("yarn.lock")).toBe(false);
    expect(keepFile("data/raw.csv")).toBe(false);
    expect(keepFile("paper.pdf")).toBe(false);
    expect(keepFile("dist.zip")).toBe(false);
  });
  it("3,000줄 넘는 파일 제외", () => {
    const big = Array.from({ length: 3001 }, (_, i) => `x = ${i}`).join("\n");
    expect(codeBlocks("r", [{ path: "big.py", content: big }]).blocks).toEqual([]);
  });
  it("import만 있는 문단은 버리고 5줄 미만 문단은 다음 문단과 합친다(40줄 이하)", () => {
    const src = ["import os", "import sys", "", "a = 1", "", "def f():", "    return a", ""].join("\n");
    const { blocks } = codeBlocks("r", [{ path: "m.py", content: src }]);
    expect(blocks.map((b) => b.id)).toEqual(["C-r:m.py:4-7"]);
  });
  it("os.walk 순서: 폴더 안 파일 먼저, 그다음 하위 폴더", () => {
    expect(["b/x.py", "a.py", "a/z.py", "c.py"].sort(walkOrder)).toEqual(["a.py", "c.py", "a/z.py", "b/x.py"]);
  });
});

describe("DART 사업의 내용 → 문장", () => {
  it("위험관리 항목은 빼고, 소제목은 항목으로 쓰고, 표는 개수만 센다", () => {
    const out = companyFromParts([
      { title: "1. 사업의 개요", paras: ["당사는 국내외 고객에게 메모리 반도체를 공급하고 있습니다. 매출 확대를 추진하고 있습니다."], tables: 2 },
      { title: "2. 주요 제품", paras: ["가. 판매 전략", "당사는 지역별 특성을 고려하여 차별화된 판매 전략을 추진하고 있습니다."], tables: 0 },
      { title: "5. 위험관리 및 파생거래", paras: ["당사는 환율 변동 위험을 관리하기 위해 파생상품 계약을 체결하고 있습니다."], tables: 1 },
    ]);
    expect(out.sentences.map((s) => [s.id, s.section])).toEqual([
      ["S-1", "1. 사업의 개요"],
      ["S-2", "1. 사업의 개요"],
      ["S-3", "가. 판매 전략"],
    ]);
    expect(out.dropped).toEqual({ 표: 3, "DART 위험관리 항목": 1 });
    expect(out.chunks).toEqual([["S-1", "S-2", "S-3"]]);
  });
});
