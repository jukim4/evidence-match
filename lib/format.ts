// 화면 표시용: 업종 이름(한국표준산업분류 중분류, DART induty_code 앞 두 자리), 금액·인원 표기
import { regionLabel } from "./region";
import type { CompanyScale, CompanyType, Region } from "./types";

const KSIC: Record<string, string> = {
  "01": "농업", "02": "임업", "03": "어업", "05": "석탄·원유·천연가스 광업", "06": "금속 광업", "07": "비금속광물 광업", "08": "광업 지원 서비스",
  "10": "식료품 제조", "11": "음료 제조", "12": "담배 제조", "13": "섬유제품 제조", "14": "의복·모피 제조", "15": "가죽·가방·신발 제조",
  "16": "목재·나무제품 제조", "17": "펄프·종이 제조", "18": "인쇄·기록매체 복제", "19": "코크스·석유정제품 제조",
  "20": "화학물질·화학제품 제조", "21": "의료용 물질·의약품 제조", "22": "고무·플라스틱 제조", "23": "비금속 광물제품 제조",
  "24": "1차 금속 제조", "25": "금속가공제품 제조", "26": "전자부품·컴퓨터·통신장비 제조", "27": "의료·정밀·광학기기 제조",
  "28": "전기장비 제조", "29": "기타 기계·장비 제조", "30": "자동차·트레일러 제조", "31": "기타 운송장비 제조", "32": "가구 제조",
  "33": "기타 제품 제조", "34": "산업용 기계·장비 수리", "35": "전기·가스·증기 공급", "36": "수도업", "37": "하수·폐수 처리",
  "38": "폐기물 처리·원료 재생", "39": "환경 정화·복원", "41": "종합 건설", "42": "전문직별 공사", "45": "자동차·부품 판매",
  "46": "도매·상품 중개", "47": "소매", "49": "육상 운송", "50": "수상 운송", "51": "항공 운송", "52": "창고·운송 관련 서비스",
  "55": "숙박", "56": "음식점·주점", "58": "출판", "59": "영상·오디오 제작·배급", "60": "방송", "61": "우편·통신",
  "62": "컴퓨터 프로그래밍·시스템 통합", "63": "정보서비스", "64": "금융", "65": "보험·연금", "66": "금융·보험 관련 서비스",
  "68": "부동산", "70": "연구개발", "71": "전문 서비스", "72": "건축기술·엔지니어링", "73": "기타 과학기술 서비스",
  "74": "사업시설 관리·조경", "75": "사업 지원 서비스", "76": "임대(부동산 제외)", "84": "공공행정", "85": "교육", "86": "보건",
  "87": "사회복지", "90": "창작·예술·여가", "91": "스포츠·오락", "94": "협회·단체", "95": "개인·소비용품 수리", "96": "기타 개인 서비스",
};

export function industryName(code?: string): string {
  if (!code) return "";
  return KSIC[code.slice(0, 2)] || "";
}

/** 원 단위 금액 → "12.3조" / "4,560억" */
export function won(n?: number): string {
  if (n === undefined) return "";
  const sign = n < 0 ? "-" : "";
  const a = Math.abs(n);
  if (a >= 1e12) return `${sign}${(a / 1e12).toFixed(a >= 1e13 ? 0 : 1)}조`;
  if (a >= 1e8) return `${sign}${Math.round(a / 1e8).toLocaleString()}억`;
  return `${sign}${Math.round(a / 1e4).toLocaleString()}만`;
}

/** 목록 한 줄용 규모 요약 */
export function scaleLine(s?: CompanyScale): string {
  if (!s) return "규모 정보 없음";
  const parts = [
    s.revenue !== undefined ? `매출 ${won(s.revenue)}` : "",
    s.assets !== undefined ? `자산 ${won(s.assets)}` : "",
    s.employees !== undefined ? `직원 ${s.employees.toLocaleString()}명` : "",
  ].filter(Boolean);
  return parts.length ? `${parts.join(" · ")} (${s.year}${s.fs ? `, ${s.fs}` : ""})` : "규모 정보 없음";
}

/** 목록 한 줄: 구분 · 위치 · 업종 · 규모 */
export function companyLine(c: { type: CompanyType; region?: Region | null; scale?: CompanyScale; corp?: { induty_code?: string } }): string {
  return [c.type, regionLabel(c.region) || "위치 확인 안 됨", industryName(c.corp?.induty_code), scaleLine(c.scale)].filter(Boolean).join(" · ");
}

/** 희망 지역에 드는지. 지역을 고르지 않았으면 모두 통과, 위치를 모르는 회사는 지역을 골랐을 때 뺀다 */
export const inRegions = (r: Region | null | undefined, regions: string[] | undefined) => !regions?.length || (!!r && regions.includes(r.sido));
