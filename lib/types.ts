// 회사 데이터 구조 (DART). 12/15 주제 전환으로 지원자·직무 태그 타입은 지웠다.

// 기업 구분: 공기업 이름 목록 → 공기업·공공기관 / 사업보고서 "중소기업 등 해당 여부" → 중소기업·중견기업, 둘 다 미해당이면 대기업
export type CompanyType = "대기업" | "중견기업" | "중소기업" | "공기업·공공기관" | "확인 안 됨";
export const COMPANY_TYPES: CompanyType[] = ["대기업", "중견기업", "중소기업", "공기업·공공기관", "확인 안 됨"];

/** 회사 규모 (DART 단일회사 주요계정·직원 현황, 단위: 원·명) */
export type CompanyScale = {
  year: number; // 사업연도
  fs?: "연결" | "별도";
  revenue?: number; // 매출액(금융사는 영업수익)
  operatingIncome?: number;
  assets?: number;
  employees?: number;
};

/** 회사 위치 (DART 기업개황 주소에서). sido는 짧은 이름: 서울·경기·충북 … */
export type Region = { sido: string; sigungu: string };

export type Sentence = { id: string; page: number; section: string; text: string }; // page 0 = 쪽 정보 없음(DART XML)

export type CompanyDoc = {
  companyId: string;
  name: string;
  type: CompanyType;
  typeBasis: string; // 구분 근거 (화면에 표시)
  scale?: CompanyScale;
  region?: Region | null; // null = 주소에서 지역을 찾지 못함
  source: { kind: "dart"; rcept_no: string; report_nm: string; url: string };
  sentences: Sentence[];
  chunks: string[][]; // 묶음 = 문장 id 배열, 8,000자 이하
  dropped: Record<string, number>;
  corp?: { induty_code?: string; hm_url?: string; corp_cls?: string; adres?: string };
  rag?: boolean; // 후보 풀 회사이고 지금 보고서의 검색 색인이 있음 (서버가 응답할 때만 붙인다)
};
