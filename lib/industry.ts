// 희망 업종: 한국표준산업분류(DART induty_code) 중분류를 사용자가 고르기 쉬운 묶음으로 나눈다.
// 지주회사(649…)는 금융과 섞이지 않게 따로 둔다 (녹십자홀딩스처럼 사업회사를 거느린 지주사가 많다).
export const INDUSTRY_GROUPS: { label: string; prefixes: string[] }[] = [
  { label: "바이오·제약·의료", prefixes: ["21", "27", "86"] },
  { label: "식품·음료", prefixes: ["10", "11", "12"] },
  { label: "화학·소재", prefixes: ["19", "20", "22", "23"] },
  { label: "금속·철강", prefixes: ["24", "25"] },
  { label: "전자·반도체·전기", prefixes: ["26", "28"] },
  { label: "기계·장비", prefixes: ["29", "34"] },
  { label: "자동차·조선·운송장비", prefixes: ["30", "31"] },
  { label: "섬유·의류·생활용품", prefixes: ["13", "14", "15", "16", "17", "18", "32", "33"] },
  { label: "에너지·환경", prefixes: ["05", "06", "07", "08", "35", "36", "37", "38", "39"] },
  { label: "건설·부동산", prefixes: ["41", "42", "68"] },
  { label: "유통·무역", prefixes: ["45", "46", "47"] },
  { label: "운송·물류", prefixes: ["49", "50", "51", "52"] },
  { label: "IT·통신·콘텐츠", prefixes: ["58", "59", "60", "61", "62", "63"] },
  { label: "지주회사", prefixes: ["649"] },
  { label: "금융·보험", prefixes: ["64", "65", "66"] },
];
export const OTHER_GROUP = "서비스·기타";
export const INDUSTRY_LABELS = [...INDUSTRY_GROUPS.map((g) => g.label), OTHER_GROUP];

/** 업종 코드 → 묶음 이름. 앞에서부터 찾으므로 지주회사(649)가 금융(64)보다 먼저 걸린다 */
export function industryGroup(code?: string): string {
  const c = (code || "").trim();
  if (!c) return OTHER_GROUP;
  return INDUSTRY_GROUPS.find((g) => g.prefixes.some((p) => c.startsWith(p)))?.label || OTHER_GROUP;
}

/** 희망 업종에 드는지. 고르지 않았으면 모두 통과 */
export const inIndustries = (code: string | undefined, groups: string[] | undefined) => !groups?.length || groups.includes(industryGroup(code));
