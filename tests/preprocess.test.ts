// SPEC 12절 2단계: lib/preprocess.ts가 tools/preprocess.py와 같은 결과를 내는지 비교한다.
// 정답은 tests/golden/gen.py(파이썬 참고 구현)로 만든 파일과 tests/fixtures의 전처리 결과.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { chunkSentences, companyFromParts, noisy, plen, RE_HEAD, splitSentences } from "@/lib/preprocess";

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
