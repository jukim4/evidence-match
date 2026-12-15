// RAG 검색 (lib/rag.ts): 덩어리 만들기, int8 저장 형식, 코사인 검색, 검증 (네트워크 없음)
import { describe, expect, it } from "vitest";
import { validateNeeds, validateReasons } from "@/lib/judge";
import { emptyContent } from "@/lib/preprocess";
import { allowedIds, cosineAt, decodeIndex, encodeIndex, normalize, passagesOf, passageText, ragGroups, retrieve, skippable, tagQuery, toInt8 } from "@/lib/rag";
import type { Sentence } from "@/lib/types";

const S = (id: string, section: string, text: string): Sentence => ({ id, page: 0, section, text });

describe("덩어리 만들기", () => {
  it("같은 항목 안에서 이어지는 문장을 글자 수·문장 수 한도까지 묶고, 항목이 바뀌면 새 덩어리", () => {
    const ss = [S("S-1", "가", "a".repeat(150)), S("S-2", "가", "b".repeat(150)), S("S-3", "가", "c".repeat(150)), S("S-4", "나", "d"), S("S-5", "나", "e"), S("S-6", "나", "f")];
    expect(passagesOf(ss, 400, 2).map((p) => p.ids)).toEqual([["S-1", "S-2"], ["S-3"], ["S-4", "S-5"], ["S-6"]]);
  });
  it("한도보다 긴 문장은 그 문장 하나가 덩어리", () => {
    expect(passagesOf([S("S-1", "가", "x".repeat(900)), S("S-2", "가", "y")]).map((p) => p.ids)).toEqual([["S-1"], ["S-2"]]);
  });
  it("임베딩 글은 [항목] 문장들, 태그 검색 글은 정의·회사 쪽 표현 (희망 직무 줄 없음)", () => {
    const ss = [S("S-1", "가", "하나"), S("S-2", "가", "둘")];
    const by = new Map(ss.map((s) => [s.id, s]));
    expect(passageText(passagesOf(ss)[0], by)).toBe("[가] 하나 둘");
    expect(tagQuery({ name: "GMP", definition: "의약품 제조 기준", company_terms: ["GMP 인증", ""] })).toBe("필요한 역량: GMP — 의약품 제조 기준\n회사 보고서 표현: GMP 인증");
  });
});

describe("int8 저장과 검색", () => {
  const vecs = [
    [1, 0, 0, 0],
    [0.9, 0.1, 0, 0],
    [0, 0, 1, 0],
    [0, 0.2, 0.9, 0.1],
  ];
  const passages = vecs.map((_, i) => ({ ids: [`S-${i + 1}`], section: "가" }));
  it("파일로 쓰고 읽어도 머리와 벡터가 같다", () => {
    const bin = encodeIndex({ model: "m", dim: 4, rcept_no: "2026", builtAt: "t", passages }, vecs.map(toInt8));
    const ix = decodeIndex(bin);
    expect(ix).toMatchObject({ model: "m", dim: 4, rcept_no: "2026", passages });
    expect([...ix.data.subarray(0, 4)]).toEqual([127, 0, 0, 0]);
    expect(() => decodeIndex(bin.subarray(0, bin.length - 1))).toThrow();
    expect(() => encodeIndex({ model: "m", dim: 4, rcept_no: "", builtAt: "", passages }, [toInt8([1, 0, 0, 0])])).toThrow();
  });
  it("int8로 줄여도 코사인은 원래 값과 거의 같다", () => {
    const a = [0.3, -0.2, 0.5, 0.1];
    const b = [0.25, -0.1, 0.6, 0.05];
    const exact = a.reduce((n, x, i) => n + x * b[i], 0) / Math.hypot(...a) / Math.hypot(...b);
    expect(cosineAt(normalize(a), toInt8(b), 0)).toBeCloseTo(exact, 2);
  });
  it("태그마다 코사인이 높은 덩어리 k개, 허용 번호는 태그별로 따로", () => {
    const ix = decodeIndex(encodeIndex({ model: "m", dim: 4, rcept_no: "", builtAt: "", passages }, vecs.map(toInt8)));
    const hits = retrieve(ix, [
      { tag: "A", vec: normalize([1, 0, 0, 0]) },
      { tag: "B", vec: normalize([0, 0, 1, 0]) },
    ], 2);
    expect(hits.map((h) => h.hits.map((x) => x.ids[0]))).toEqual([["S-1", "S-2"], ["S-3", "S-4"]]);
    expect(hits[0].hits[0].score).toBeCloseTo(1, 2);
    const allowed = allowedIds(hits);
    expect([...allowed.get("A")!]).toEqual(["S-1", "S-2"]);
  });
});

describe("v5 검증: 태그마다 검색된 번호만 인정", () => {
  it("보낸 문장이라도 다른 태그 검색 결과면 '검색 결과 밖 번호'로 버린다", () => {
    const allowed = new Map([
      ["A", new Set(["S-1", "S-2"])],
      ["B", new Set(["S-3"])],
    ]);
    const v = validateNeeds(
      [
        { tag: "A", level: "직접", ids: ["S-3", "S-1"] },
        { tag: "B", level: "간접", ids: ["S-1"] },
      ],
      ["S-1", "S-2", "S-3"],
      ["A", "B"],
      allowed,
    );
    expect(v.picks).toEqual([{ id: "S-1", ids: ["S-1"], type: "직접", tag: "A" }]);
    expect(v.cut).toEqual([
      { what: "회사 S-3 (A)", why: "검색 결과 밖 번호" },
      { what: "회사 S-1 (B)", why: "검색 결과 밖 번호" },
    ]);
  });
});

describe("프롬프트 3 v3 응답 검증 (회사당 1번)", () => {
  it("P-번호로 보낸 순서에 맞추고, 빠지거나 빈 이유는 failed, weak가 우선, 겹치면 처음 것", () => {
    const out = validateReasons(
      [
        { pair: "P-2", weak: true, reason: "무시" },
        { pair: "P-1", reason: " 이유 " },
        { pair: "P-1", reason: "두 번째" },
        { pair: "P-9", reason: "범위 밖" },
        { pair: "P-3", reason: "" },
      ],
      4,
    );
    expect(out).toEqual([{ reason: "이유" }, { weak: true }, { failed: true }, { failed: true }]);
  });
});

describe("내용 없는 문장·덩어리 (12/15)", () => {
  it("전처리 규칙: 60자 미만 표 안내, *로 시작하는 각주·목록. 내용이 붙은 긴 표 안내는 남긴다", () => {
    expect(emptyContent("2026년 3분기 누적 당사의 투자집행 현황은 다음과 같습니다")).toBe("표 안내");
    expect(emptyContent("그 내역은 아래와 같습니다.")).toBe("표 안내");
    expect(emptyContent("* 관련 공시: 기타 주요내용 - 2025.03.28 주요사항보고서(영업양수결정)")).toBe("각주·목록");
    expect(
      emptyContent("연결회사는 일본 간사이페인트 등과 기술도입 계약을 체결하고 있고, (주)티케이파트너스와 부동산 매매계약을 체결하고 있으며 주요 계약내용은 다음과 같습니다."),
    ).toBeNull();
    expect(emptyContent("등록 특허를 보유하고 있습니다.")).toBeNull(); // 짧다는 이유만으로 버리지 않는다
  });
  it("검색: 내용 없는 문장을 빼고 50자 미만인 덩어리는 건너뛰고, 번호에서도 뺀다", () => {
    const ss = [
      S("S-1", "투자", "2026년 3분기 누적 당사의 투자집행 현황은 다음과 같습니다"),
      S("S-2", "계약", "* 관련 공시: 기타 주요내용 - 2025.03.28 주요사항보고서(영업양수결정) - 2025.03.28 합병등종료보고서"),
      S("S-3", "판매", "지역별 특성을 고려하여 차별화된 제품 전략으로 지역별 전략 고객 매출 확대를 추진하고 있습니다."),
      S("S-4", "판매", "그 내역은 다음과 같습니다."),
    ];
    const by = new Map(ss.map((s) => [s.id, s]));
    const ps = passagesOf(ss);
    expect(ps.map((p) => skippable(p, by))).toEqual([true, true, false]);
    const vecs = [[1, 0], [1, 0], [0.9, 0.1]].map(toInt8);
    const data = new Int8Array(6);
    vecs.forEach((v, i) => data.set(v, i * 2));
    const hits = retrieve({ passages: ps, data, dim: 2 }, [{ tag: "A", vec: normalize([1, 0]) }], 3, { byId: by });
    expect(hits[0].hits.map((h) => h.ids)).toEqual([["S-3"]]); // S-1·S-2 덩어리는 건너뛰고, S-4(표 안내)는 번호에서 뺌
  });
  it("겹침 없이: 순위마다 태그 순서대로, 다른 태그가 고른 덩어리는 건너뛰고 다음 순위", () => {
    const ps = [0, 1, 2, 3].map((i) => ({ ids: [`S-${i + 1}`], section: "가" }));
    const vecs = [[1, 0], [0.9, 0.3], [0.3, 0.9], [0, 1]].map(toInt8);
    const data = new Int8Array(8);
    vecs.forEach((v, i) => data.set(v, i * 2));
    const q = [
      { tag: "A", vec: normalize([1, 0]) },
      { tag: "B", vec: normalize([1, 0.05]) },
    ];
    const ix = { passages: ps, data, dim: 2 };
    expect(retrieve(ix, q, 2).map((h) => h.hits.map((x) => x.ids[0]))).toEqual([["S-1", "S-2"], ["S-1", "S-2"]]);
    expect(retrieve(ix, q, 2, { exclusive: true }).map((h) => h.hits.map((x) => x.ids[0]))).toEqual([["S-1", "S-3"], ["S-2", "S-4"]]);
  });
  it("문맥: 같은 항목의 바로 앞 문장을 번호 없이 붙이고, 항목이 다르거나 덩어리 안이면 붙이지 않는다", () => {
    const ss = [S("S-1", "판매", "당사 판매 전략은 네 가지입니다."), S("S-2", "판매", "또한 지역별 전략을 추진합니다."), S("S-3", "연구", "연구소를 운영합니다.")];
    const g = ragGroups(
      [{ tag: "A", hits: [{ passage: 0, score: 1, ids: ["S-2"] }, { passage: 1, score: 0.9, ids: ["S-3"] }, { passage: 2, score: 0.8, ids: ["S-1", "S-2"] }] }],
      ss,
    );
    expect(g[0].blocks.map((b) => [b.section, b.context, b.sentences.map((s) => s.id)])).toEqual([
      ["판매", "당사 판매 전략은 네 가지입니다.", ["S-2"]],
      ["연구", undefined, ["S-3"]],
      ["판매", undefined, ["S-1", "S-2"]],
    ]);
  });
});
