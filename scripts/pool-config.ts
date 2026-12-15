// 후보 풀 기준 (12/10 결정): 직무와 무관하게 공시 기준으로 전부 담는다.
//   ① 그해 3/1~5/31에 사업보고서를 낸 유가증권시장 상장사(corp_cls=Y) 전체
//   ② DART에 사업보고서를 낸 공기업·공공기관 (lib/public-orgs.ts 이름 목록, 유가증권·기타법인 모두)
//   단, 직원이 없는 투자상품은 뺀다 (아래 EXCLUDE_NAME)
// 직무에 맞는 회사는 추천할 때 태그 표현 등장 횟수(1차 거르기)로 고른다.
export const FILING_WINDOW = { from: "0301", to: "0531" };
export const SLEEP_MS = 150; // DART 연속 호출 간격

// 직원이 없는 투자상품은 채용이 없으므로 뺀다 (받기 전에 회사 이름으로 거른다).
//   리츠(부동산투자회사), 스팩(기업인수목적회사), 선박투자회사, 인프라 투융자회사
// 공시 목록에는 줄임 이름("신한알파리츠"), 기업개황에는 정식 이름("…위탁관리부동산투자회사")이 나와 둘 다 본다.
// "리츠"는 이름 끝일 때만 (메리츠금융지주는 남긴다).
export const EXCLUDE_NAME = /부동산투자회사|기업인수목적|스팩|선박투자회사|투융자회사|리츠$/;
export const isInvestmentVehicle = (...names: (string | undefined)[]) =>
  names.some((n) => !!n && EXCLUDE_NAME.test(n.replace(/\(주\)|㈜|주식회사|\s/g, "")));
