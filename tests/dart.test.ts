// DART 원문 XML → "사업의 내용" 추출. 실제 키 없이 DART 문서 구조를 흉내 낸 XML로 확인한다.
// (실제 응답 확인은 DART_API_KEY를 넣고 npm run build-pool 로 한다)
import { describe, expect, it } from "vitest";
import { classify, companyType, decode, extractBusinessSection, findCorp, fiscalYear, parseCorpXml, parseEmployees, parseFinancials, parseSizeFlags } from "@/lib/dart";
import { companyLine, inRegions, scaleLine, won } from "@/lib/format";
import { regionLabel, regionOf } from "@/lib/region";
import { companyFromParts } from "@/lib/preprocess";

const XML = `<?xml version="1.0" encoding="utf-8"?>
<DOCUMENT xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<DOCUMENT-NAME ACODE="11011">사업보고서</DOCUMENT-NAME>
<BODY>
<SECTION-1 ACLASS="MANDATORY"><TITLE ATOC="Y" AASSOCNOTE="D-0-1-0-0">I. 회사의 개요</TITLE>
<P>회사의 개요 문장은 사업의 내용이 아니므로 포함하지 않습니다.</P></SECTION-1>
<SECTION-1 ACLASS="MANDATORY"><TITLE ATOC="Y" AASSOCNOTE="D-0-2-0-0">II. 사업의 내용</TITLE>
<SECTION-2 ACLASS="MANDATORY"><TITLE ATOC="Y" AASSOCNOTE="D-0-2-1-0">1. 사업의 개요</TITLE>
<P>당사는 바이오의약품 위탁개발생산 사업을 영위하고 있습니다. 당사는 글로벌 고객사와 장기 계약을 확대하고 있습니다.</P>
<P><SPAN USERMARK="B">가. 판매 전략</SPAN></P>
<P>당사는 품질 경쟁력을 바탕으로 신규 고객 수주를&cr;추진하고 있습니다.</P>
<TABLE BORDER="1"><TBODY><TR><TD><P>표 안의 문장은 표와 함께 통째로 빠져야 합니다.</P></TD></TR></TBODY></TABLE>
<P>(단위 : 백만원)</P>
</SECTION-2>
<SECTION-2 ACLASS="MANDATORY"><TITLE ATOC="Y">5. 위험관리 및 파생거래</TITLE>
<P>당사는 환율 변동에 따른 위험을 관리하기 위해 통화선도 계약을 체결하고 있습니다.</P>
<SECTION-3><TITLE>가. 시장위험</TITLE><P>당사는 이자율 변동 위험을 줄이기 위해 변동금리 차입을 관리하고 있습니다.</P></SECTION-3>
</SECTION-2>
<SECTION-2 ACLASS="MANDATORY"><TITLE ATOC="Y">6. 주요계약 및 연구개발활동</TITLE>
<P>당사는 차세대 세포배양 공정 개발을 위해 연구개발 인력을 확충하고 있습니다.</P>
<TABLE-GROUP><TABLE><TR><TD>연구개발비</TD></TR></TABLE></TABLE-GROUP>
</SECTION-2>
</SECTION-1>
<SECTION-1><TITLE ATOC="Y">III. 재무에 관한 사항</TITLE><P>재무 문장은 포함하지 않습니다만 길게 적어 둡니다.</P></SECTION-1>
</BODY></DOCUMENT>`;

describe("extractBusinessSection", () => {
  const parts = extractBusinessSection(XML);
  it("II. 사업의 내용만, 하위 항목별로 나눈다", () => {
    expect(parts?.map((p) => p.title)).toEqual(["1. 사업의 개요", "5. 위험관리 및 파생거래", "가. 시장위험", "6. 주요계약 및 연구개발활동"]);
    const all = parts!.flatMap((p) => p.paras).join(" ");
    expect(all).not.toContain("회사의 개요 문장");
    expect(all).not.toContain("재무 문장");
    expect(all).not.toContain("표 안의 문장");
  });
  it("표는 개수만 세고, 위험관리 항목과 그 하위 섹션은 skip", () => {
    expect(parts?.map((p) => [p.tables, !!p.skip])).toEqual([
      [1, false],
      [0, true],
      [0, true],
      [1, false],
    ]);
  });
  it("전처리하면 위험관리 문장은 빠지고 소제목은 항목이 된다", () => {
    const { sentences, dropped } = companyFromParts(parts!);
    expect(sentences.map((s) => [s.id, s.section, s.text])).toEqual([
      ["S-1", "1. 사업의 개요", "당사는 바이오의약품 위탁개발생산 사업을 영위하고 있습니다"],
      ["S-2", "1. 사업의 개요", "당사는 글로벌 고객사와 장기 계약을 확대하고 있습니다."],
      ["S-3", "가. 판매 전략", "당사는 품질 경쟁력을 바탕으로 신규 고객 수주를 추진하고 있습니다."],
      ["S-4", "6. 주요계약 및 연구개발활동", "당사는 차세대 세포배양 공정 개발을 위해 연구개발 인력을 확충하고 있습니다."],
    ]);
    expect(dropped).toEqual({ 표: 2, 짧음: 1, "DART 위험관리 항목": 2 }); // "(단위 : 백만원)"은 15자 미만이라 짧음이 먼저
  });
  it("사업의 내용이 없으면 null (보고서 형식을 인식하지 못함)", () => {
    expect(extractBusinessSection("<DOCUMENT><BODY><SECTION-1><TITLE>I. 회사의 개요</TITLE></SECTION-1></BODY></DOCUMENT>")).toBeNull();
  });
});

describe("고유번호·회사 구분", () => {
  const rows = parseCorpXml(`<result>
<list><corp_code>00126380</corp_code><corp_name>삼성전자</corp_name><stock_code>005930</stock_code><modify_date>20250101</modify_date></list>
<list><corp_code>00000001</corp_code><corp_name>삼성전자서비스</corp_name><stock_code> </stock_code><modify_date>20250101</modify_date></list>
<list><corp_code>00159193</corp_code><corp_name>한국전력공사</corp_name><stock_code>015760</stock_code><modify_date>20250101</modify_date></list>
</result>`);
  it("corpCode.xml 파싱", () => {
    expect(rows).toHaveLength(3);
    expect(rows[1].stock_code).toBe("");
  });
  it("정확히 같은 이름 먼저, 없으면 포함하는 이름(상장사 먼저)", () => {
    expect(findCorp(rows, "삼성전자").map((r) => r.corp_name)).toEqual(["삼성전자"]);
    expect(findCorp(rows, "삼성").map((r) => r.corp_name)).toEqual(["삼성전자", "삼성전자서비스"]);
    expect(findCorp(rows, "없는회사")).toEqual([]);
  });
  it("공기업 이름 목록으로 대상 구분", () => {
    expect(companyType("한국전력공사")).toBe("공기업·공공기관");
    expect(companyType("삼성전자")).toBe("확인 안 됨"); // 보고서를 읽기 전에는 이름만으로 대기업이라 하지 않는다
  });
  it("UTF-8이 아니면 EUC-KR로 읽는다", () => {
    const euckr = new Uint8Array([0xbb, 0xe7, 0xbe, 0xf7]); // "사업"
    expect(decode(euckr)).toBe("사업");
    expect(decode(new TextEncoder().encode("사업"))).toBe("사업");
  });
});

describe("기업 구분 (사업보고서 '중소기업 등 해당 여부')", () => {
  const table = (sme: string, mid: string) =>
    `<SECTION-2><TITLE>1. 회사의 개요</TITLE><TABLE><TBODY>` +
    `<TR><TD>중소기업 해당 여부</TD><TD>${sme}</TD></TR>` +
    `<TR><TD>벤처기업 해당 여부</TD><TD>미해당</TD></TR>` +
    `<TR><TD>중견기업 해당 여부</TD><TD>${mid}</TD></TR>` +
    `</TBODY></TABLE></SECTION-2>`;
  it("표 칸을 읽어 해당·미해당을 구분한다", () => {
    expect(parseSizeFlags(table("미해당", "미해당"))).toEqual({ sme: false, midsize: false });
    expect(parseSizeFlags(table("해당", "미해당"))).toEqual({ sme: true, midsize: false });
    expect(parseSizeFlags(table("미해당", "해당"))).toEqual({ sme: false, midsize: true });
    expect(parseSizeFlags("<P>표 없음</P>")).toEqual({ sme: null, midsize: null });
  });
  it("공기업 목록 → 중소 → 중견 → 둘 다 미해당이면 대기업, 못 찾으면 확인 안 됨", () => {
    expect(classify("한국전력공사", { sme: false, midsize: false }).type).toBe("공기업·공공기관");
    expect(classify("가상바이오", { sme: true, midsize: false }).type).toBe("중소기업");
    expect(classify("가상제약", { sme: false, midsize: true }).type).toBe("중견기업");
    const big = classify("가상전자", { sme: false, midsize: false }, "사업보고서 (2025.12)");
    expect(big.type).toBe("대기업");
    expect(big.typeBasis).toContain("모두 미해당");
    expect(big.typeBasis).toContain("사업보고서 (2025.12)");
    expect(classify("가상화학", { sme: null, midsize: null }).type).toBe("확인 안 됨");
    expect(classify("가상화학", { sme: false, midsize: null }).type).toBe("확인 안 됨");
  });
});

describe("회사 규모 (주요계정·직원 현황)", () => {
  it("연결이 있으면 연결, 없으면 별도. 금융사는 영업수익", () => {
    const rows = [
      { account_nm: "매출액", fs_div: "OFS", thstrm_amount: "100" },
      { account_nm: "매출액", fs_div: "CFS", thstrm_amount: "1,000,000,000,000" },
      { account_nm: "영업이익", fs_div: "CFS", thstrm_amount: "-5,000,000,000" },
      { account_nm: "자산총계", fs_div: "CFS", thstrm_amount: "2,000,000,000,000" },
    ];
    expect(parseFinancials(rows)).toEqual({ fs: "연결", revenue: 1e12, operatingIncome: -5e9, assets: 2e12 });
    expect(parseFinancials([{ account_nm: "영업수익", fs_div: "OFS", thstrm_amount: "300" }])).toEqual({ fs: "별도", revenue: 300, operatingIncome: undefined, assets: undefined });
    expect(parseFinancials([])).toBeNull();
  });
  it("직원 수: 합계 행 → 부문별 소계의 합 → 전체 합", () => {
    expect(parseEmployees([{ fo_bbm: "DX", sexdstn: "남", sm: "100" }, { fo_bbm: "합계", sexdstn: "", sm: "1,234" }])).toBe(1234);
    expect(
      parseEmployees([
        { fo_bbm: "DX", sexdstn: "남", sm: "60" },
        { fo_bbm: "DX", sexdstn: "합계", sm: "100" },
        { fo_bbm: "DS", sexdstn: "여", sm: "20" },
        { fo_bbm: "DS", sexdstn: "합계", sm: "50" },
      ]),
    ).toBe(150);
    expect(parseEmployees([{ fo_bbm: "-", sexdstn: "남", sm: "7" }, { fo_bbm: "-", sexdstn: "여", sm: "3" }])).toBe(10);
    expect(parseEmployees([])).toBeUndefined();
  });
  it("사업연도는 사업보고서 결산월에서", () => {
    expect(fiscalYear({ report_nm: "사업보고서 (2025.12)" } as never)).toBe(2025);
  });
  it("표시: 조·억 단위, 한 줄 요약", () => {
    expect(won(12_345_000_000_000)).toBe("12조");
    expect(won(1_500_000_000_000)).toBe("1.5조");
    expect(won(456_000_000_000)).toBe("4,560억");
    expect(won(-3_000_000_000)).toBe("-30억");
    expect(scaleLine({ year: 2025, fs: "연결", revenue: 1.5e12, employees: 1200 })).toBe("매출 1.5조 · 직원 1,200명 (2025, 연결)");
    expect(scaleLine(undefined)).toBe("규모 정보 없음");
    expect(companyLine({ type: "중견기업", corp: { induty_code: "21210" } })).toBe("중견기업 · 위치 확인 안 됨 · 의료용 물질·의약품 제조 · 규모 정보 없음");
  });
});

describe("회사 위치 (기업개황 주소 → 시·도, 시·군·구)", () => {
  it("주소 형태가 달라도 시·도와 시·군·구를 찾는다", () => {
    expect(regionOf("인천광역시 연수구 송도바이오대로 300")).toEqual({ sido: "인천", sigungu: "연수구" });
    expect(regionOf("(우)13529 경기도 성남시 분당구 판교역로 1")).toEqual({ sido: "경기", sigungu: "성남시" });
    expect(regionOf("서울특별시 중구 세종대로 1")).toEqual({ sido: "서울", sigungu: "중구" });
    expect(regionOf("충청북도 청주시 흥덕구 오송읍")).toEqual({ sido: "충북", sigungu: "청주시" });
    expect(regionOf("강원특별자치도 춘천시 중앙로 1")).toEqual({ sido: "강원", sigungu: "춘천시" });
    expect(regionOf("전북특별자치도 전주시 덕진구")).toEqual({ sido: "전북", sigungu: "전주시" });
    expect(regionOf("세종특별자치시 한누리대로 1")).toEqual({ sido: "세종", sigungu: "" });
    expect(regionOf("경기 광주시 오포읍")).toEqual({ sido: "경기", sigungu: "광주시" });
    expect(regionOf("광주광역시 북구 첨단과기로")).toEqual({ sido: "광주", sigungu: "북구" });
  });
  it("해외·빈 주소는 null, 표시는 '시·도 시·군·구'", () => {
    expect(regionOf("1 Market St, San Francisco, CA")).toBeNull();
    expect(regionOf("")).toBeNull();
    expect(regionLabel({ sido: "경기", sigungu: "성남시" })).toBe("경기 성남시");
    expect(regionLabel(null)).toBe("");
  });
});

describe("위치·공기업 이름 보정 (전체 풀 받은 뒤 발견)", () => {
  it("띄어 쓰지 않은 주소, 광주·전남 통합 이름", () => {
    expect(regionOf("서울시마포구 양화로 45")).toEqual({ sido: "서울", sigungu: "마포구" });
    expect(regionOf("전남광주통합특별시 광산구 어등대로 658 -")).toEqual({ sido: "광주", sigungu: "광산구" });
    expect(regionOf("전남광주통합특별시 순천시 해룡면")).toEqual({ sido: "전남", sigungu: "순천시" });
    expect(regionOf("Grand Cayman, KY1-1001,Cayman Islands")).toBeNull();
  });
  it("공기업 이름은 (주)·주식회사·띄어쓰기를 떼고 비교", () => {
    for (const n of ["한국전력공사(주)", "한국수력원자력주식회사", "한국남동발전 주식회사", "(주)강원랜드", "한전KPS(주)"]) expect(companyType(n)).toBe("공기업·공공기관");
    expect(companyType("대한전선(주)")).toBe("확인 안 됨");
  });
});

describe("희망 지역 거르기", () => {
  it("지역을 고르지 않으면 모두, 고르면 그 시·도만, 위치를 모르면 뺀다", () => {
    expect(inRegions({ sido: "인천", sigungu: "연수구" }, [])).toBe(true);
    expect(inRegions(null, [])).toBe(true);
    expect(inRegions({ sido: "인천", sigungu: "연수구" }, ["서울", "인천"])).toBe(true);
    expect(inRegions({ sido: "경기", sigungu: "성남시" }, ["서울", "인천"])).toBe(false);
    expect(inRegions(null, ["서울"])).toBe(false);
  });
  it("목록 한 줄에 위치가 들어간다", () => {
    expect(companyLine({ type: "대기업", region: { sido: "인천", sigungu: "연수구" }, corp: { induty_code: "21" } })).toBe("대기업 · 인천 연수구 · 의료용 물질·의약품 제조 · 규모 정보 없음");
  });
});
