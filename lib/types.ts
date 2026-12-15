// SPEC 4절 데이터 구조. PDF 업로드는 범위에서 뺐으므로 source는 dart만 둔다.

export type Tag = { name: string; definition: string; company_terms: string[]; applicant_terms: string[] };
export type TagSet = {
  job: string;
  tags: Tag[];
  out_of_scope: { name: "직무 밖"; definition: string };
  hash: string; // 태그 이름·정의의 sha1
};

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

/** 직무 수요 근거의 강도 (프롬프트 1 v4): 직접 = 문장이 그 업무·조직·설비를 직접 말함, 간접 = 그 사업에 그 역량이 반드시 필요함 */
export type DirectionType = "직접" | "간접";
/** 태그 하나의 수요 근거: id = 대표 문장(가장 분명한 것), ids = 근거 문장 전부(최대 2) */
export type CompanyPick = { id: string; ids: string[]; type: DirectionType; tag: string };

export type CodeEvidence = { id: string; kind: "코드"; repo: string; path: string; start: number; end: number; code: string };
export type ReadmeEvidence = { id: string; kind: "README"; repo: string; path: string; line: number; text: string };
export type EssayEvidence = { id: string; kind: "자기소개서"; text: string };
export type Evidence = CodeEvidence | ReadmeEvidence | EssayEvidence;
export type EvidencePick = { id: string; tag: string; quote_words: string[] };

export type Match = { direction: CompanyPick; sentence: Sentence; evidence: Evidence; pick: EvidencePick; reason: string };
export type Cut = { what: string; why: string };
export type Result = {
  fit: Match[];
  gap: { direction: CompanyPick; sentence: Sentence }[];
  cut: Cut[];
  total: number;
  low: boolean;
  direct: number; // 직접 근거가 있는 태그 수 (순위 보조)
};
