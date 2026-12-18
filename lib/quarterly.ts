// 분기·반기 보고서 주요계정 (12/15, 1분기 모드). 순수 함수만 둔다.
// 숫자는 주요계정 API가 주는 정정 반영 숫자이고, 시점은 최초 제출일 기준이다 (연간과 같은 처리).
// 같은 응답에 재무상태표 행(자산총계·부채총계·자본총계)이 함께 오므로 추가 호출 없이 받는다.
import { amount, isAmendment, type AccountRow, type Filing } from "./financials";

export type Reprt = "11013" | "11012" | "11014";
export const REPRT: Record<Reprt, { name: string; month: string; detail: string; kind: RegExp; endMonth: number; endDay: number }> = {
  "11013": { name: "1분기", month: "03", detail: "A003", kind: /분기보고서/, endMonth: 2, endDay: 31 },
  "11012": { name: "반기", month: "06", detail: "A002", kind: /반기보고서/, endMonth: 5, endDay: 30 },
  "11014": { name: "3분기", month: "09", detail: "A003", kind: /분기보고서/, endMonth: 8, endDay: 30 },
};
export const isReprt = (s: string): s is Reprt => s in REPRT;

export type QAcc = {
  revenue: number | null; // 해당 분기(3개월). 1분기는 누적과 같다
  revenue_add: number | null; // 누적 (반기·3분기에서 의미 있음)
  operatingIncome: number | null;
  operatingIncome_add: number | null;
  netIncome: number | null;
  assets: number | null; // 분기 말 자산총계
  liabilities: number | null; // 분기 말 부채총계
  equity: number | null; // 분기 말 자본총계
};
export type QPeriod = { CFS?: QAcc; OFS?: QAcc; rcept_no_api: string };
export type QuarterRow = AccountRow & { thstrm_add_amount?: string };

const clean = (s: string) => s.replace(/\s/g, "");
const RE = {
  revenue: /^(매출액|수익\(매출액\)|영업수익|매출)$/,
  operatingIncome: /^(영업이익|영업이익\(손실\)|영업손실|영업손익)$/,
  netIncome: /^((연결)?(분기|반기|당기)순이익|(연결)?(분기|반기|당기)순이익\(손실\)|(분기|반기|당기)순손실|(분기|반기|당기)순손익)$/,
  assets: /^자산총계$/,
  liabilities: /^부채총계$/,
  equity: /^자본총계$/,
};

/** 한 회사·한 기간: 연결(CFS)·별도(OFS)를 둘 다 저장한다 (증가율은 두 해가 같은 기준일 때만 계산하려고) */
export function pickQuarter(rows: QuarterRow[]): QPeriod | null {
  const out: QPeriod = { rcept_no_api: rows[0]?.rcept_no || "" };
  for (const div of ["CFS", "OFS"] as const) {
    const mine = rows.filter((r) => r.fs_div === div);
    if (!mine.length) continue;
    const row = (re: RegExp, sj?: string) => mine.find((x) => re.test(clean(x.account_nm)) && (!sj || x.sj_div === sj));
    const v = (re: RegExp, sj?: string) => amount(row(re, sj)?.thstrm_amount) ?? null;
    const add = (re: RegExp) => amount(row(re, "IS")?.thstrm_add_amount) ?? null;
    out[div] = {
      revenue: v(RE.revenue, "IS"),
      revenue_add: add(RE.revenue),
      operatingIncome: v(RE.operatingIncome, "IS"),
      operatingIncome_add: add(RE.operatingIncome),
      netIncome: v(RE.netIncome, "IS"),
      assets: v(RE.assets, "BS"),
      liabilities: v(RE.liabilities, "BS"),
      equity: v(RE.equity, "BS"),
    };
  }
  return out.CFS || out.OFS ? out : null;
}

// ───── 법정 기한: 분기·반기 종료 후 45일, 토·일·공휴일이면 다음 영업일 ─────
// 기한 근처(5월 중순·8월 중순·11월 중순)에 걸리는 공휴일만 둔다. 예: 2024.05.15 부처님오신날 → 1분기 기한 2024.05.16.
const HOLIDAYS = new Set([
  // 부처님오신날·대체공휴일
  "20150525", "20160514", "20170503", "20180522", "20190512", "20200430", "20210519", "20220508", "20230527", "20230529",
  "20240515", "20250505", "20250506", "20260524", "20260525", "20270513",
  // 광복절·대체공휴일·임시공휴일
  "20150814", "20150815", "20160815", "20170815", "20180815", "20190815", "20200815", "20200817", "20210815", "20210816",
  "20220815", "20230815", "20240815", "20250815", "20260815", "20260817", "20270815", "20270816",
]);
const ymd = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, "");

export function quarterDeadline(year: number, reprt: Reprt): string {
  const r = REPRT[reprt];
  const d = new Date(Date.UTC(year, r.endMonth, r.endDay) + 45 * 86400_000);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6 || HOLIDAYS.has(ymd(d))) d.setUTCDate(d.getUTCDate() + 1);
  return ymd(d);
}
/** 화면에 보이는 예측 시점 = 기한 다음 날 (기한까지 제출된 보고서를 쓴다) */
export function dayAfter(s: string): string {
  const d = new Date(Date.UTC(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6))) + 86400_000);
  return ymd(d);
}

/** 보고서 이름의 기간: "분기보고서 (2024.03)" → {year 2024, month "03"} */
export function reportPeriod(report_nm: string): { year: number; month: string } | null {
  const m = /\((\d{4})\.(\d{2})\)/.exec(report_nm);
  return m ? { year: Number(m[1]), month: m[2] } : null;
}

/** 기간별 최초 제출본: 대괄호 머리가 없고 이름·월이 맞는 것 중 접수일이 가장 이른 것 */
export function originalQuarterFilings(list: Filing[], reprt: Reprt): Record<number, Filing> {
  const r = REPRT[reprt];
  const out: Record<number, Filing> = {};
  for (const f of list) {
    if (!r.kind.test(f.report_nm) || isAmendment(f.report_nm)) continue;
    const p = reportPeriod(f.report_nm);
    if (!p || p.month !== r.month) continue;
    const cur = out[p.year];
    if (!cur || f.rcept_dt < cur.rcept_dt || (f.rcept_dt === cur.rcept_dt && f.rcept_no < cur.rcept_no)) out[p.year] = f;
  }
  return out;
}

// ───── 저장 형식: data/quarterly/<reprt>/<companyId>.json ─────
export type QuarterFin = {
  companyId: string;
  name: string;
  induty_code: string;
  reprt: Reprt;
  // filed = 최초 제출본 접수일. filedFrom "주요계정" = 최초본을 못 찾아 주요계정 접수일로 대신 (기한 이전일 때만)
  // revenueFrom: 주요계정에 매출 행이 없어 전체 재무제표에서 채운 기준이 있음 (12/18, lib/revenue-fix.ts)
  periods: Record<string, QPeriod & { filed: string | null; report_nm: string | null; rcept_no: string | null; filedFrom?: "주요계정"; revenueFrom?: string }>;
};

/** 연간 withApiFiled와 같은 규칙: 최초본이 없으면 주요계정 접수일이 법정 기한 이전일 때만 공시일로 쓴다 */
export function withApiFiledQ(q: QuarterFin): QuarterFin {
  let changed = false;
  const periods: QuarterFin["periods"] = {};
  for (const [y, v] of Object.entries(q.periods)) {
    const d = /^\d{8}/.test(v.rcept_no_api) ? v.rcept_no_api.slice(0, 8) : "";
    if (!v.filed && d && d <= quarterDeadline(Number(y), q.reprt)) {
      periods[y] = { ...v, filed: d, filedFrom: "주요계정" };
      changed = true;
    } else periods[y] = v;
  }
  return changed ? { ...q, periods } : q;
}
