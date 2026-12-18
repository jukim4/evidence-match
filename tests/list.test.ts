// 12/11 변경: 1차 거르기 단어 단위·희귀도, 희망 업종, 회사 사업 정리(프롬프트 4)
import { describe, expect, it } from "vitest";
import { industryGroup, inIndustries } from "@/lib/industry";
import { selectForOverview, validateOverview } from "@/lib/overview";
import { overviewPrompt, template } from "@/lib/prompts";
import type { Sentence } from "@/lib/types";

describe("희망 업종", () => {
  it("업종 코드를 묶음으로, 지주회사(649)는 금융보다 먼저", () => {
    expect(industryGroup("21102")).toBe("바이오·제약·의료");
    expect(industryGroup("212")).toBe("바이오·제약·의료");
    expect(industryGroup("64992")).toBe("지주회사");
    expect(industryGroup("649")).toBe("지주회사");
    expect(industryGroup("64121")).toBe("금융·보험");
    expect(industryGroup("715")).toBe("서비스·기타");
    expect(industryGroup("")).toBe("서비스·기타");
  });
  it("고르지 않으면 모두, 고르면 그 묶음만", () => {
    expect(inIndustries("21102", [])).toBe(true);
    expect(inIndustries("21102", ["바이오·제약·의료"])).toBe(true);
    expect(inIndustries("26110", ["바이오·제약·의료"])).toBe(false);
  });
});

describe("회사 사업 정리 (프롬프트 4)", () => {
  const S = (id: string, section: string, text = `${id} 문장입니다.`): Sentence => ({ id, page: 0, section, text });
  const sent = [S("S-1", "1. 사업의 개요"), S("S-2", "2. 주요 제품"), S("S-3", "6. 연구개발"), S("S-4", "7. 기타 참고사항")];

  it("목록에 없는 번호·겹친 번호는 버리고 센다, 분류마다 3개까지", () => {
    const o = validateOverview({ main: ["S-1", "S-9999"], revenue: ["S-2", "S-1"], projects: ["S-3"], plans: [] }, sent, 120);
    expect(o.main.map((s) => s.id)).toEqual(["S-1"]);
    expect(o.revenue.map((s) => s.id)).toEqual(["S-2"]);
    expect(o.projects.map((s) => s.id)).toEqual(["S-3"]);
    expect(o.plans).toEqual([]);
    expect(o.dropped).toBe(2); // S-9999(목록 밖), S-1(겹침)
    expect(o.sent).toBe(4);
    expect(o.total).toBe(120);
    const many = validateOverview({ main: ["S-1", "S-2", "S-3", "S-4"] }, sent, 4);
    expect(many.main).toHaveLength(3);
    expect(many.dropped).toBe(1);
  });
  it("길면 개요·제품·매출·연구개발·계획 항목을 먼저 담고 원래 순서로 돌려준다", () => {
    const long = [S("S-1", "5. 위험관리", "가".repeat(50)), S("S-2", "1. 사업의 개요", "나".repeat(50)), S("S-3", "3. 원재료", "다".repeat(50))];
    expect(selectForOverview(long, 10_000).map((s) => s.id)).toEqual(["S-1", "S-2", "S-3"]);
    expect(selectForOverview(long, 75).map((s) => s.id)).toEqual(["S-2"]); // 문장 하나 크기 = 글자 + 항목 이름 + 12
  });
  it("프롬프트: 원문 템플릿에서 실행 예시를 잘라 내고 회사·문장 목록을 붙인다", () => {
    expect(template("overview")).toContain("[프롬프트 4");
    expect(template("overview")).not.toContain("한빛바이오");
    const p = overviewPrompt("가상바이오", [S("S-1", "1. 사업의 개요", "당사는 CDMO 사업을 합니다.")]);
    expect(p).toContain("---- 입력 ----\n회사: 가상바이오\nS-1 [1. 사업의 개요] 당사는 CDMO 사업을 합니다.");
  });
});
