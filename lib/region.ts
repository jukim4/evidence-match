// 회사 위치: DART 기업개황 주소(adres) → 시·도, 시·군·구. 지역 거르기와 화면 표시에 쓴다.
import type { Region } from "./types";

// 시·도 (짧은 이름 순서는 화면 선택 목록 순서)
export const SIDO: { short: string; names: string[] }[] = [
  { short: "서울", names: ["서울특별시", "서울시", "서울"] },
  { short: "경기", names: ["경기도", "경기"] },
  { short: "인천", names: ["인천광역시", "인천시", "인천"] },
  { short: "부산", names: ["부산광역시", "부산시", "부산"] },
  { short: "대구", names: ["대구광역시", "대구시", "대구"] },
  { short: "광주", names: ["광주광역시", "광주"] },
  { short: "대전", names: ["대전광역시", "대전시", "대전"] },
  { short: "울산", names: ["울산광역시", "울산시", "울산"] },
  { short: "세종", names: ["세종특별자치시", "세종시", "세종"] },
  { short: "강원", names: ["강원특별자치도", "강원도", "강원"] },
  { short: "충북", names: ["충청북도", "충북"] },
  { short: "충남", names: ["충청남도", "충남"] },
  { short: "전북", names: ["전북특별자치도", "전라북도", "전북"] },
  { short: "전남", names: ["전라남도", "전남"] },
  { short: "경북", names: ["경상북도", "경북"] },
  { short: "경남", names: ["경상남도", "경남"] },
  { short: "제주", names: ["제주특별자치도", "제주도", "제주"] },
];
export const SIDO_SHORT = SIDO.map((s) => s.short);

const LOOKUP = new Map(SIDO.flatMap((s) => s.names.map((n) => [n, s.short] as const)));
// 긴 이름부터 맞춰 본다 ("서울시마포구"처럼 띄어 쓰지 않은 주소)
const PREFIXES = [...LOOKUP.keys()].sort((a, b) => b.length - a.length);
// 2026년 광주·전남 통합 이름. 옛 광주광역시 자치구면 광주, 그 밖은 전남으로 본다.
const MERGED = ["전남광주통합특별시", "광주전남통합특별시"];
const GWANGJU_GU = new Set(["동구", "서구", "남구", "북구", "광산구"]);

/**
 * 주소 앞쪽에서 시·도를 찾고, 바로 뒤가 시·군·구로 끝나면 함께 돌려준다. 못 찾으면 null (해외 주소 등).
 * "(우)13529 경기도 성남시 분당구 …" → { sido: "경기", sigungu: "성남시" }
 * 광주는 "광주광역시"와 "경기도 광주시"를 구분하려고 앞에서부터 찾는다.
 */
export function regionOf(adres?: string): Region | null {
  if (!adres) return null;
  const tokens = adres
    .replace(/\(\s*우\s*\)|우\)|\(\s*\d{3}-?\d{2,3}\s*\)/g, " ")
    .replace(/[(),]/g, " ")
    .split(/\s+/)
    .filter((t) => t && !/^\d{3}-?\d{2,3}$/.test(t));
  const gu = (t: string) => (/^[가-힣]+(시|군|구)$/.test(t) ? t : "");
  for (let i = 0; i < Math.min(tokens.length, 4); i++) {
    const tok = tokens[i];
    let next = tokens[i + 1] || "";
    const merged = MERGED.find((m) => tok.startsWith(m));
    if (merged) {
      if (tok !== merged) next = tok.slice(merged.length);
      return { sido: GWANGJU_GU.has(next) ? "광주" : "전남", sigungu: gu(next) };
    }
    let sido = LOOKUP.get(tok);
    if (!sido) {
      const pre = PREFIXES.find((p) => tok.startsWith(p) && p.length >= 2 && /^[가-힣]+(시|군|구)/.test(tok.slice(p.length)));
      if (!pre) continue;
      sido = LOOKUP.get(pre)!;
      const rest = tok.slice(pre.length);
      next = (/^[가-힣]+?(시|군|구)/.exec(rest) || [""])[0];
    }
    return { sido, sigungu: sido !== "세종" ? gu(next) : "" };
  }
  return null;
}

export const regionLabel = (r?: Region | null) => (r ? [r.sido, r.sigungu].filter(Boolean).join(" ") : "");
