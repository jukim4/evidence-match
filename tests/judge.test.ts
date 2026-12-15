// SPEC 12절 5단계: 8절 판정 규칙마다 단위 테스트. AI 응답은 모의(mock)로 넣는다.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  analyze,
  buildResult,
  dedupeEvidence,
  fitRatio,
  gapText,
  pair,
  rank,
  reasonKey,
  validateEvidence,
  validateNeeds,
  type EvidenceItem,
} from "@/lib/judge";
import { essaySentences } from "@/lib/preprocess";
import { chunkScore, countTerm, topChunks } from "@/lib/score";
import { selectForNeeds } from "@/lib/company-view";
import type { CodeEvidence, CompanyPick, Evidence, ReadmeEvidence, Result, Sentence } from "@/lib/types";

const FIX = join(__dirname, "fixtures");
const read = (p: string) => JSON.parse(readFileSync(join(FIX, p), "utf-8"));
const tagsFix = read("tags_marketing.json");
const TAGS: string[] = tagsFix.tags.map((t: { name: string }) => t.name);
const sk = read("companies/sk_hynix.json");
const chunk1: string[] = sk.chunks[0];
const sentences = new Map<string, Sentence>(sk.sentences.map((s: Sentence) => [s.id, s]));
const app = read("applicant/preprocessed.json");

// fixture 전처리 결과를 Evidence 형태로
const evidence: Evidence[] = [
  ...app.code_blocks.map((b: { id: string; code: string }) => {
    const [, repo, path, range] = /^C-([^:]+):(.+):(\d+-\d+)$/.exec(b.id) as RegExpExecArray;
    const [start, end] = range.split("-").map(Number);
    return { id: b.id, kind: "코드", repo, path, start, end, code: b.code } as CodeEvidence;
  }),
  ...app.readme.map((r: { id: string; text: string }) => {
    const [, repo, path, line] = /^R-([^:]+):(.+):(\d+)$/.exec(r.id) as RegExpExecArray;
    return { id: r.id, kind: "README", repo, path, line: Number(line), text: r.text } as ReadmeEvidence;
  }),
  ...essaySentences(readFileSync(join(FIX, "applicant", "자기소개서.txt"), "utf-8")),
];
const byId = new Map(evidence.map((e) => [e.id, e]));
// 태그 하나의 수요 근거 (v4)
const need = (id: string, tag: string, type: CompanyPick["type"] = "직접"): CompanyPick => ({ id, ids: [id], type, tag });
const item = (id: string, tag: string, quote_words: string[]): EvidenceItem => ({
  pick: { id, tag, quote_words },
  evidence: byId.get(id) as Evidence,
});

describe("규칙 1: 번호·태그 검증 (프롬프트 1 v4: 태그마다 수요 근거)", () => {
  it("예외 2: 없는 번호(S-9999)는 제외된 매칭 · 번호 없음, 남은 번호가 없으면 그 태그는 근거 없음", () => {
    const { picks, cut } = validateNeeds(
      [
        { tag: "지역·글로벌 현지화", level: "직접", ids: ["S-44", "S-9999"] },
        { tag: "CRM·리텐션", level: "간접", ids: ["S-9999"] },
      ],
      chunk1,
      TAGS,
    );
    expect(picks).toEqual([{ id: "S-44", ids: ["S-44"], type: "직접", tag: "지역·글로벌 현지화" }]);
    expect(cut).toEqual([
      { what: "회사 S-9999 (지역·글로벌 현지화)", why: "번호 없음" },
      { what: "회사 S-9999 (CRM·리텐션)", why: "번호 없음" },
    ]);
  });
  it("보낸 목록 밖 번호(S-150)도 번호 없음", () => {
    const { cut } = validateNeeds([{ tag: "CRM·리텐션", level: "직접", ids: ["S-150"] }], chunk1, TAGS);
    expect(cut[0].why).toBe("번호 없음");
  });
  it("목록 밖 태그는 제외된 매칭 · 목록 밖 태그, 직무 밖 태그는 수요에서 뺀다", () => {
    const { picks, cut } = validateNeeds(
      [
        { tag: "반도체 설계", level: "직접", ids: ["S-42"] },
        { tag: "직무 밖", level: "직접", ids: ["S-43"] },
      ],
      chunk1,
      TAGS,
    );
    expect(picks).toEqual([]);
    expect(cut).toEqual([{ what: "회사 S-42 (반도체 설계)", why: "목록 밖 태그" }]);
  });
  it("같은 태그가 다시 나오면 처음 것만, 번호는 2개까지·중복 제거, 대표 문장은 첫 번호", () => {
    const { picks } = validateNeeds(
      [
        { tag: "CRM·리텐션", level: "간접", ids: ["S-43", "S-43", "S-42", "S-44"] },
        { tag: "CRM·리텐션", level: "직접", ids: ["S-44"] },
      ],
      chunk1,
      TAGS,
    );
    expect(picks).toEqual([{ id: "S-43", ids: ["S-43", "S-42"], type: "간접", tag: "CRM·리텐션" }]);
  });
  it("근거 번호가 없으면 번호 없음", () => {
    const { cut } = validateEvidence([{ id: "E-9-9", tag: "CRM·리텐션", quote_words: ["이탈"] }], evidence, TAGS);
    expect(cut).toEqual([{ what: "근거 E-9-9 (CRM·리텐션)", why: "번호 없음" }]);
  });
});

describe("규칙 2: 인용 단어 검증", () => {
  it("예외 3: 원문에 없는 단어가 하나라도 있으면 그 근거를 버리고 사유를 남긴다", () => {
    const { picks, cut } = validateEvidence(
      [
        { id: "E-4-2", tag: "지역·글로벌 현지화", quote_words: ["현지 대학생 다섯 명", "자주 쓰는 표현으로"] },
        { id: "E-2-2", tag: "실험·A/B 테스트", quote_words: ["A/B 테스트", "전환율 40% 상승"] },
      ],
      evidence,
      TAGS,
    );
    expect(picks.map((p) => p.id)).toEqual(["E-4-2"]);
    expect(cut).toEqual([{ what: "근거 E-2-2 (실험·A/B 테스트)", why: "인용 단어 불일치" }]);
  });
  it("코드 근거는 줄 번호를 뗀 원문과 대조한다", () => {
    const { picks } = validateEvidence(
      [{ id: "C-crm-push-abtest:ab_test.py:14-19", tag: "실험·A/B 테스트", quote_words: ["chi2_contingency(table)", "카이제곱 검정"] }],
      evidence,
      TAGS,
    );
    expect(picks).toHaveLength(1);
  });
  it("빈 quote_words는 불일치로 본다", () => {
    const { cut } = validateEvidence([{ id: "E-4-2", tag: "지역·글로벌 현지화", quote_words: [] }], evidence, TAGS);
    expect(cut[0].why).toBe("인용 단어 불일치");
  });
});

describe("규칙 3: 중복 제거", () => {
  it("같은 레포·같은 태그면 코드 블록 하나만 (README보다 코드)", () => {
    const out = dedupeEvidence([
      item("R-crm-push-abtest:README.md:8", "실험·A/B 테스트", ["카이제곱 검정"]),
      item("C-crm-push-abtest:ab_test.py:14-19", "실험·A/B 테스트", ["chi2_contingency"]),
      item("C-crm-push-abtest:ab_test.py:4-11", "실험·A/B 테스트", ["groupby"]),
    ]);
    expect(out.map((x) => x.evidence.id)).toEqual(["C-crm-push-abtest:ab_test.py:14-19"]);
  });
  it("다른 레포면 따로 남는다", () => {
    const out = dedupeEvidence([
      item("C-crm-push-abtest:ab_test.py:4-11", "마케팅 데이터 분석", ["groupby"]),
      item("C-reels-weekly-report:weekly_report.py:12-16", "마케팅 데이터 분석", ["groupby"]),
    ]);
    expect(out).toHaveLength(2);
  });
  it("같은 태그의 자기소개서 문장은 가장 앞 문장 하나만", () => {
    const out = dedupeEvidence([
      item("E-2-3", "실험·A/B 테스트", ["2주간 실험한 결과"]),
      item("E-1-2", "실험·A/B 테스트", ["실험으로 검증한 문구"]),
    ]);
    expect(out.map((x) => x.evidence.id)).toEqual(["E-1-2"]);
  });
});

describe("규칙 4·6: 짝짓기와 부족한 점", () => {
  const dirs = [need("S-43", "CRM·리텐션"), need("S-44", "지역·글로벌 현지화"), need("S-42", "B2B·고객사 관계", "간접")];
  it("같은 태그 근거가 여럿이면 코드 > README > 자기소개서", () => {
    const { candidates } = pair(dirs.slice(0, 1), sentences, [
      item("E-2-1", "CRM·리텐션", ["앱 푸시"]),
      item("R-crm-push-abtest:README.md:6", "CRM·리텐션", ["이탈 고객"]),
      item("C-crm-push-abtest:segments.sql:1-15", "CRM·리텐션", ["segment"]),
    ]);
    expect(candidates[0].evidence.id).toBe("C-crm-push-abtest:segments.sql:1-15");
  });
  it("같은 태그 근거가 없는 방향은 부족한 점, 문구는 고정", () => {
    const { candidates, gap } = pair(dirs, sentences, [item("E-4-2", "지역·글로벌 현지화", ["현지 대학생 다섯 명"])]);
    expect(candidates.map((c) => c.direction.id)).toEqual(["S-44"]);
    expect(gap.map((g) => g.direction.id)).toEqual(["S-43", "S-42"]);
    expect(gapText(gap[0].direction.tag, gap[0].sentence, gap[0].direction.type)).toBe(
      "회사 사업에 'CRM·리텐션' 역량이 필요하다는 근거(직접, 16쪽 · (4) 판매 전략)가 있지만, 제출한 레포와 자기소개서에서 근거를 찾지 못했습니다.",
    );
  });
  it("쪽 정보가 없는 DART 문장은 항목만 표시", () => {
    expect(gapText("CRM·리텐션", { id: "S-1", page: 0, section: "2. 주요 제품", text: "" }, "간접")).toContain("(간접, 2. 주요 제품)");
  });
});

describe("규칙 5·7: 이유 확인과 일치도", () => {
  const dirs = [need("S-42", "마케팅 데이터 분석"), need("S-43", "CRM·리텐션", "간접"), need("S-44", "지역·글로벌 현지화")];
  const ev = [
    item("C-crm-push-abtest:ab_test.py:4-11", "마케팅 데이터 분석", ["groupby"]),
    item("E-4-2", "지역·글로벌 현지화", ["현지 대학생 다섯 명"]),
  ];
  it("weak이면 제외된 매칭(연결 약함)으로 가고 분모에는 남는다", () => {
    const { candidates, gap } = pair(dirs, sentences, ev);
    const reasons = {
      [reasonKey(candidates[0])]: { weak: true as const },
      [reasonKey(candidates[1])]: { reason: "회사는 지역별 전략을 추진합니다. 지원자는 현지 표현을 조사했습니다." },
    };
    const r = buildResult({ candidates, gap, cut: [], reasons, low: false });
    expect(r.fit.map((m) => m.sentence.id)).toEqual(["S-44"]);
    expect(r.cut).toEqual([{ what: "회사 S-42 ↔ 근거 C-crm-push-abtest:ab_test.py:4-11 (마케팅 데이터 분석)", why: "연결 약함" }]);
    expect(r.total).toBe(3); // 맞는 점 1 + 부족한 점 1 + 연결 약함 1
    expect(`${r.fit.length} / ${r.total}`).toBe("1 / 3");
    expect(fitRatio(r)).toBeCloseTo(1 / 3);
    expect(r.direct).toBe(2); // 직접 근거 태그: 마케팅 데이터 분석(연결 약함 포함), 지역·글로벌 현지화
  });
  it("번호 없음·목록 밖 태그 제외는 분모에 넣지 않는다", () => {
    const r = buildResult({ candidates: [], gap: [], cut: [{ what: "회사 S-9999", why: "번호 없음" }], reasons: {}, low: true });
    expect(r.total).toBe(0);
    expect(fitRatio(r)).toBe(0);
  });
});

describe("규칙 8: 순위", () => {
  const res = (fit: number, total: number, low = false, direct = 0): Result => ({
    fit: Array(fit).fill({}),
    gap: [],
    cut: [],
    total,
    low,
    direct,
  });
  it("직무 수요 근거 적음은 맨 아래, 그다음 맞는 점 개수, 직접 근거 태그 수, 일치도", () => {
    const rows = [
      { name: "A 1/1", result: res(1, 1) },
      { name: "B 2/4 직접3", result: res(2, 4, false, 3) },
      { name: "C 3/3 low", result: res(3, 3, true) },
      { name: "D 2/2", result: res(2, 2) },
    ];
    expect(rank(rows).map((r) => r.name)).toEqual(["B 2/4 직접3", "D 2/2", "A 1/1", "C 3/3 low"]);
    // 직접 근거 수가 같으면 일치도
    expect(rank([{ name: "B", result: res(2, 4) }, { name: "D", result: res(2, 2) }]).map((r) => r.name)).toEqual(["D", "B"]);
  });
});

describe("태그 삭제: AI를 다시 부르지 않고 계산에서만 뺀다", () => {
  it("지운 태그의 방향·근거는 빠지고, 지운 방향 수를 알려준다", () => {
    const dirs = [need("S-43", "CRM·리텐션"), need("S-44", "지역·글로벌 현지화"), need("S-42", "마케팅 데이터 분석")];
    const active = new Set(TAGS.filter((t) => t !== "CRM·리텐션"));
    const { result, skipped } = analyze({
      directions: dirs,
      directionCut: [],
      sentences,
      evidence: [item("E-2-1", "CRM·리텐션", ["앱 푸시"]), item("E-4-2", "지역·글로벌 현지화", ["현지 대학생 다섯 명"])],
      activeTags: active,
      reasons: {},
    });
    expect(skipped).toBe(1);
    expect(result.fit.map((m) => m.direction.id)).toEqual(["S-44"]);
    expect(result.gap.map((g) => g.direction.id)).toEqual(["S-42"]);
    expect(result.low).toBe(false); // 수요 근거 태그 3개 (3개 미만이 아님)
  });
  it("수요 근거가 있는 태그가 3개 미만이면 직무 수요 근거 적음", () => {
    const { result } = analyze({
      directions: [need("S-44", "지역·글로벌 현지화")],
      directionCut: [],
      sentences,
      evidence: [],
      activeTags: new Set(TAGS),
      reasons: {},
    });
    expect(result.low).toBe(true);
  });
});

describe("1차 거르기 점수 (company_terms 등장 횟수)", () => {
  it("겹치지 않게 센다, 대소문자 무시", () => {
    expect(countTerm("고객 관계와 고객 관계 유지", "고객 관계")).toBe(2);
    expect(countTerm("SNS sns", "SNS")).toBe(2);
    expect(chunkScore(["지역별 고객", "해외 지역별"], ["지역별", "해외"])).toBe(3);
  });
  it("점수 높은 묶음 2개, 같은 점수면 앞 묶음", () => {
    expect(topChunks([["a"], ["고객 고객"], ["고객"], ["고객 고객"]], ["고객"])).toEqual([
      { index: 1, score: 2 },
      { index: 3, score: 2 },
    ]);
  });
});

describe("프롬프트 1에 보낼 문장 (v4: 회사당 1번)", () => {
  const S = (id: string, section: string, text: string): Sentence => ({ id, page: 0, section, text });
  it("2만 자 안이면 전부 보낸다", () => {
    const all = [S("S-1", "5. 위험관리", "가"), S("S-2", "1. 사업의 개요", "나")];
    expect(selectForNeeds(all, ["품질"])).toEqual(all);
  });
  it("넘치면 수요 항목(개요·생산·품질…)을 먼저, 그 안에서 태그 단어가 많은 문장부터 담고 원래 순서로 돌려준다", () => {
    const all = [
      S("S-1", "5. 위험관리", "품질 품질 " + "가".repeat(40)),
      S("S-2", "1. 사업의 개요", "나".repeat(46)),
      S("S-3", "3. 생산 및 설비", "품질 시험 설비 " + "다".repeat(38)),
      S("S-4", "4. 매출", "라".repeat(46)),
    ];
    const size = (s: Sentence) => s.text.length + s.section.length + 12;
    const limit = size(all[1]) + size(all[2]) + 5; // 수요 항목 두 문장만 들어가는 크기
    expect(selectForNeeds(all, ["품질 시험"], undefined, limit).map((s) => s.id)).toEqual(["S-2", "S-3"]);
    expect(selectForNeeds(all, ["품질 시험"], undefined, size(all[2]) + 1).map((s) => s.id)).toEqual(["S-3"]); // 단어 점수 높은 쪽 먼저
  });
});
