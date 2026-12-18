// 재무 수집 (12/15 주제 전환, Must 1). 순수 함수만 둔다: 계정 맞추기, 연결/별도 고르기, 최초 제출본 공시일 고르기.
// 0단계 시험(tests/results/step0-financials.md) 결과로 정한 규칙:
// - 주요계정은 2015 사업연도부터 받아진다. 다중회사 API(fnlttMultiAcnt)와 단일회사 API 숫자가 같았다.
// - 연결(CFS)이 있으면 연결, 없으면 별도(OFS).
// - 당기순이익은 같은 이름 행이 2개씩 오지만 표본 207건 모두 값이 같았다 → 첫 행.
// - 주요계정의 접수번호는 정정 공시 것일 수 있어(27/209건) 공시일로 쓰지 않는다 → 공시검색(list.json)의 최초 제출본 접수일.

export const FIRST_YEAR = 2015;

export type AccountRow = {
  rcept_no?: string;
  corp_code?: string;
  bsns_year?: string;
  fs_div?: string;
  sj_div?: string;
  account_nm: string;
  thstrm_amount?: string;
};

export const ACCOUNT = {
  revenue: /^(매출액|수익\(매출액\)|영업수익|매출)$/,
  operatingIncome: /^(영업이익|영업이익\(손실\)|영업손실|영업손익)$/,
  netIncome: /^((연결)?당기순이익|(연결)?당기순이익\(손실\)|당기순손실|당기순손익)$/,
} as const;
export type AccountKey = keyof typeof ACCOUNT;
export const ACCOUNT_KEYS = Object.keys(ACCOUNT) as AccountKey[];

const clean = (s: string) => s.replace(/\s/g, "");
export const amount = (s?: string) => {
  const t = (s || "").replace(/[,\s]/g, "");
  return /^-?\d+$/.test(t) ? Number(t) : undefined;
};

/** 한 회사·한 해: 연결 우선, 없으면 별도. 계정이 없거나 숫자가 아니면 null (빈 값은 채우지 않는다) */
export type YearFin = {
  fs: "연결" | "별도";
  revenue: number | null;
  operatingIncome: number | null;
  netIncome: number | null;
  rcept_no_api: string; // 주요계정이 돌려준 접수번호 (정정본일 수 있음, 공시일로 쓰지 않음)
};

export function pickYear(rows: AccountRow[]): YearFin | null {
  const div = rows.some((r) => r.fs_div === "CFS") ? "CFS" : rows.some((r) => r.fs_div === "OFS") ? "OFS" : null;
  if (!div) return null;
  const mine = rows.filter((r) => r.fs_div === div);
  const get = (k: AccountKey) => {
    const r = mine.find((x) => ACCOUNT[k].test(clean(x.account_nm)));
    return r ? (amount(r.thstrm_amount) ?? null) : null;
  };
  return {
    fs: div === "CFS" ? "연결" : "별도",
    revenue: get("revenue"),
    operatingIncome: get("operatingIncome"),
    netIncome: get("netIncome"),
    rcept_no_api: mine[0]?.rcept_no || "",
  };
}

// ───── 공시일: 최초 제출본 ─────

export type Filing = { report_nm: string; rcept_no: string; rcept_dt: string };

/** "[기재정정]사업보고서 (2018.12)"처럼 대괄호 머리가 있으면 정정·추가 등 → 최초 제출본이 아니다 */
export const isAmendment = (report_nm: string) => /^\s*\[/.test(report_nm);

/** 보고서 이름의 결산 연도: "사업보고서 (2018.12)" → 2018 */
export function reportYear(report_nm: string): number | null {
  const m = /\((\d{4})\.(\d{2})\)/.exec(report_nm);
  return m ? Number(m[1]) : null;
}

/**
 * 사업연도별 최초 제출본: 대괄호 머리가 없는 사업보고서 중 접수일이 가장 이른 것.
 * 최초본이 목록에 없으면(정정본만 있음) 그 해는 비운다 → 공시일을 모르는 해는 특징을 만들지 않는다.
 */
export function originalFilings(list: Filing[]): Record<number, Filing> {
  const out: Record<number, Filing> = {};
  for (const f of list) {
    if (!/사업보고서/.test(f.report_nm) || isAmendment(f.report_nm)) continue;
    const y = reportYear(f.report_nm);
    if (y === null) continue;
    const cur = out[y];
    if (!cur || f.rcept_dt < cur.rcept_dt || (f.rcept_dt === cur.rcept_dt && f.rcept_no < cur.rcept_no)) out[y] = f;
  }
  return out;
}

// ───── 저장 형식: data/financials/<companyId>.json ─────

export type CompanyFin = {
  companyId: string;
  name: string;
  induty_code: string;
  // filed = 최초 제출본 접수일 YYYYMMDD. filedFrom이 "주요계정"이면 공시검색에서 최초본을 못 찾아 주요계정 접수일로 대신한 것 (withApiFiled)
  // revenueFrom: 주요계정에 매출 행이 없어 전체 재무제표에서 채운 값 (12/18, lib/revenue-fix.ts)
  years: Record<string, YearFin & { filed: string | null; report_nm: string | null; rcept_no: string | null; filedFrom?: "주요계정"; revenueFrom?: string }>;
  excluded?: string; // "매출액 계정 없음(금융업)": 받은 해 전부에 매출액이 없음
};

export const NO_REVENUE = "매출액 계정 없음(금융업)";
/** 12/18 사용자 결정: 업종 64~66(금융·보험) 중 매출 행이 없는 해가 하나라도 있으면 제외. 모든 해에 매출이 있는 지주회사는 유지 */
export const FIN_GAP = "금융업(매출 행이 없는 해가 있음)";
export const FIN_INDUSTRIES = ["64", "65", "66"];

// ───── 예측 시점 (12/15 사용자 결정, 같은 날 수정) ─────
// 모든 회사 공통 = max(t+1년 4월 1일, t년 사업보고서 법정 제출 기한).
// 법정 기한 = 사업연도 종료(12월 31일) 후 90일째 날, 토·일이면 다음 월요일 (3월 말~4월 초에는 공휴일이 없어 주말만 본다).
//   평년은 3월 31일, 윤년은 3월 30일. 예: 2017 사업연도 → 2018.03.31(토) → 2018.04.02 → 예측 시점 2018.04.02.
// 처음에는 4월 1일로만 고정했는데, 2018.04.02(기한 당일)에 낸 최초 제출본 368곳이 "이후 제출"로 빠지는 버그가 있었다.
export function deadlineOf(t: number): string {
  const d = new Date(Date.UTC(t, 11, 31) + 90 * 86400_000);
  const dow = d.getUTCDay();
  if (dow === 6) d.setUTCDate(d.getUTCDate() + 2);
  if (dow === 0) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10).replace(/-/g, "");
}
export const cutoffOf = (t: number) => {
  const apr1 = `${t + 1}0401`;
  const dl = deadlineOf(t);
  return dl > apr1 ? dl : apr1;
};

/**
 * 공시검색에서 최초 제출본을 못 찾은 해(filed가 없음): 주요계정 API 접수번호의 날짜가 예측 시점 이전이면 그 날을 공시일로 쓴다.
 * 그 접수번호는 정정본일 수도 있지만 정정본은 최초본보다 늦게 내므로, 시점을 늦게 잡는 쪽이라 미래 정보가 들어가지 않는다.
 * 예측 시점 이후면 지금처럼 비워 둔다 (그 해 제외). 원본을 바꾸지 않고 새 객체를 돌려준다.
 */
export function withApiFiled(c: CompanyFin): CompanyFin {
  let changed = false;
  const years: CompanyFin["years"] = {};
  for (const [y, v] of Object.entries(c.years)) {
    const d = /^\d{8}/.test(v.rcept_no_api) ? v.rcept_no_api.slice(0, 8) : "";
    if (!v.filed && d && d <= cutoffOf(Number(y))) {
      years[y] = { ...v, filed: d, filedFrom: "주요계정" };
      changed = true;
    } else years[y] = v;
  }
  return changed ? { ...c, years } : c;
}

/** 받은 해가 있는데 어느 해에도 매출액이 없으면 제외 (지주회사도 매출액이 있으면 포함) */
export function exclusion(c: Pick<CompanyFin, "years"> & { induty_code?: string }): string | undefined {
  const ys = Object.values(c.years);
  if (ys.length && ys.every((y) => y.revenue === null)) return NO_REVENUE;
  if (FIN_INDUSTRIES.includes((c.induty_code || "").slice(0, 2)) && ys.some((y) => y.revenue === null)) return FIN_GAP;
  return undefined;
}
