// OpenDART 연동 (서버 전용). 개발시작키트 tools/dart_extract.py의 흐름을 옮기고, "위험관리 및 파생거래" 항목 제외를 더했다.
//   고유번호(corpCode.xml) → 공시검색(list.json) → 원본파일(document.xml, ZIP) → "II. 사업의 내용" → 전처리
import * as cheerio from "cheerio";
import type { AnyNode, Element } from "domhandler";
import { strFromU8, unzipSync } from "fflate";
import { companyFromParts, type DartPart } from "./preprocess";
import { isPublicOrg } from "./public-orgs";
import { regionOf } from "./region";
import type { CompanyDoc, CompanyScale, CompanyType } from "./types";

const API = "https://opendart.fss.or.kr/api";

export const DART_MESSAGES: Record<string, string> = {
  nokey: "서버에 DART_API_KEY가 설정되지 않았습니다.",
  "010": "DART 인증키 설정 오류입니다 (등록되지 않은 키). 관리자 확인이 필요합니다.",
  "011": "DART 인증키 설정 오류입니다 (사용할 수 없는 키). 관리자 확인이 필요합니다.",
  "012": "DART에 접근할 수 없는 IP입니다. 관리자 확인이 필요합니다.",
  "901": "DART 인증키 설정 오류입니다 (기간 만료). 관리자 확인이 필요합니다.",
  "013": "최근 정기보고서가 없는 회사입니다. 분석할 수 없습니다.",
  "014": "DART에서 원문 파일을 받을 수 없습니다.",
  "020": "오늘 DART 조회 한도를 넘었습니다. 저장된 결과만 볼 수 있습니다.",
  "100": "DART 요청 값이 올바르지 않습니다.",
  "101": "DART에 부적절한 접근입니다.",
  "800": "DART 시스템 점검 중입니다. 저장된 결과만 볼 수 있습니다.",
  "900": "DART에서 정의되지 않은 오류가 났습니다.",
  not_found: "DART에서 찾지 못함: 회사 이름을 다시 확인해 주세요.",
  no_section: "보고서 형식을 인식하지 못함: '사업의 내용' 섹션을 찾지 못했습니다.",
  network: "DART에 연결하지 못했습니다.",
};

export class DartError extends Error {
  constructor(
    public code: string,
    message?: string,
  ) {
    super(message || DART_MESSAGES[code] || `DART 오류 ${code}`);
  }
}

function key(): string {
  const k = (process.env.DART_API_KEY || "").trim();
  if (!k) throw new DartError("nokey");
  return k;
}

async function get(path: string, params: Record<string, string>): Promise<Response> {
  const q = new URLSearchParams({ crtfc_key: key(), ...params });
  try {
    return await fetch(`${API}/${path}?${q}`, { cache: "no-store" });
  } catch {
    throw new DartError("network");
  }
}

export async function getJson<T>(path: string, params: Record<string, string>): Promise<T> {
  const res = await get(path, params);
  const data = (await res.json()) as { status?: string; message?: string } & T;
  if (data.status && data.status !== "000") throw new DartError(data.status);
  return data;
}

/** ZIP이 아닌 응답(오류)에서 status 코드를 읽는다 */
function statusOf(bytes: Uint8Array): string {
  const text = strFromU8(bytes);
  const m = /"status"\s*:\s*"(\d+)"/.exec(text) || /<status>(\d+)<\/status>/.exec(text);
  return m ? m[1] : "900";
}
const isZip = (b: Uint8Array) => b.length > 1 && b[0] === 0x50 && b[1] === 0x4b;

// ───── 고유번호 ─────
export type Corp = { corp_code: string; corp_name: string; stock_code: string };
let corpCache: Promise<Corp[]> | null = null;

export function parseCorpXml(xml: string): Corp[] {
  const out: Corp[] = [];
  const re = /<list>([\s\S]*?)<\/list>/g;
  const field = (s: string, f: string) => (new RegExp(`<${f}>([^<]*)</${f}>`).exec(s)?.[1] || "").trim();
  for (let m = re.exec(xml); m; m = re.exec(xml))
    out.push({ corp_code: field(m[1], "corp_code"), corp_name: field(m[1], "corp_name"), stock_code: field(m[1], "stock_code") });
  return out;
}

export function corpList(): Promise<Corp[]> {
  if (!corpCache) {
    corpCache = (async () => {
      const res = await get("corpCode.xml", {});
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (!isZip(bytes)) throw new DartError(statusOf(bytes));
      const files = unzipSync(bytes);
      const name = Object.keys(files)[0];
      return parseCorpXml(strFromU8(files[name]));
    })().catch((e) => {
      corpCache = null;
      throw e;
    });
  }
  return corpCache;
}

/** 이름으로 찾기: 정확히 같은 이름 → 포함하는 이름, 상장사 먼저, 짧은 이름 먼저. 최대 5개 */
export function findCorp(rows: Corp[], name: string): Corp[] {
  const q = name.trim();
  const exact = rows.filter((r) => r.corp_name === q);
  const cands = exact.length ? exact : rows.filter((r) => r.corp_name.includes(q));
  return cands
    .sort((a, b) => Number(a.stock_code === "") - Number(b.stock_code === "") || a.corp_name.length - b.corp_name.length)
    .slice(0, 5);
}

// ───── 기업개황 ─────
export type CorpInfo = { corp_code: string; corp_name: string; corp_cls: string; induty_code: string; hm_url: string; stock_code: string; adres: string };
export async function companyInfo(corp_code: string): Promise<CorpInfo> {
  return getJson<CorpInfo>("company.json", { corp_code });
}

// ───── 공시검색 ─────
export type Report = { corp_code: string; corp_name: string; corp_cls: string; report_nm: string; rcept_no: string; rcept_dt: string; stock_code?: string };
type ListResp = { list?: Report[]; total_page?: number; page_no?: number };

const ymd = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, "");

export async function listReports(params: Record<string, string>): Promise<{ list: Report[]; total_page: number }> {
  try {
    const d = await getJson<ListResp>("list.json", params);
    return { list: d.list || [], total_page: d.total_page || 1 };
  } catch (e) {
    if (e instanceof DartError && e.code === "013") return { list: [], total_page: 0 };
    throw e;
  }
}

const PERIODIC = /(사업|반기|분기)보고서/;

/** 최근 18개월 정기보고서(사업·반기·분기) 최종본. 가장 최신 것과 가장 최신 사업보고서를 함께 돌려준다. */
export async function latestPeriodic(corp_code: string): Promise<{ latest: Report | null; annual: Report | null }> {
  const end = new Date();
  const bgn = new Date(end.getTime() - 548 * 86400_000);
  const { list } = await listReports({
    corp_code,
    bgn_de: ymd(bgn),
    end_de: ymd(end),
    pblntf_ty: "A",
    last_reprt_at: "Y",
    sort: "date",
    sort_mth: "desc",
    page_count: "100",
  });
  const periodic = list.filter((r) => PERIODIC.test(r.report_nm));
  return { latest: periodic[0] || null, annual: periodic.find((r) => r.report_nm.includes("사업보고서")) || null };
}

// ───── 원본파일 ─────
export function decode(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("euc-kr").decode(bytes);
  }
}

export async function fetchDocument(rcept_no: string): Promise<string> {
  const res = await get("document.xml", { rcept_no });
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (!isZip(bytes)) throw new DartError(statusOf(bytes));
  const files = unzipSync(bytes);
  const names = Object.keys(files);
  if (!names.length) throw new DartError("014");
  // 본문은 보통 접수번호와 같은 이름. 없으면 가장 큰 파일.
  const main =
    names.find((n) => n.startsWith(rcept_no) && !n.includes("_")) ||
    names.reduce((a, b) => (files[a].length >= files[b].length ? a : b));
  return decode(files[main]);
}

// ───── "II. 사업의 내용" 추출 ─────
const norm = (s: string) => s.replace(/&cr;/g, " ").replace(/\s+/g, " ").trim();
const tagOf = (n: AnyNode) => (n.type === "tag" ? (n as Element).name.toLowerCase() : "");

/** 사업의 내용 섹션을 하위 항목별 문단으로 나눈다. 표는 통째로 빼고 개수만 센다. 못 찾으면 null */
export function extractBusinessSection(xml: string): DartPart[] | null {
  const $ = cheerio.load(xml, { xml: { xmlMode: true, lowerCaseTags: true, decodeEntities: true } });
  let section: Element | null = null;
  $("title").each((_, el) => {
    if (section) return;
    if (norm($(el).text()).includes("사업의 내용")) {
      const p = $(el).closest("section-1, section-2");
      if (p.length) section = p.get(0) as Element;
    }
  });
  if (!section) return null;

  const parts: DartPart[] = [];
  let cur: DartPart = { title: "(머리말)", paras: [], tables: 0 };
  const push = () => {
    if (cur.paras.length || cur.tables) parts.push(cur);
  };
  const walk = (node: AnyNode, risk: boolean) => {
    const t = tagOf(node);
    if (t === "title") {
      const title = norm($(node).text());
      if (title.includes("사업의 내용") && !parts.length && !cur.paras.length) return;
      push();
      cur = { title, paras: [], tables: 0, skip: risk || /위험관리/.test(title) };
      return;
    }
    if (t === "table" || t === "table-group") {
      cur.tables++;
      return;
    }
    if (t === "p") {
      const text = norm($(node).text());
      if (text.length >= 2) cur.paras.push(text);
      return;
    }
    if ("children" in node) {
      // 위험관리 항목 안의 하위 섹션은 모두 뺀다
      let childRisk = risk;
      if (t.startsWith("section-")) {
        const own = (node as Element).children.find((c) => tagOf(c) === "title");
        if (own && /위험관리/.test(norm($(own).text()))) childRisk = true;
      }
      for (const c of (node as Element).children) walk(c, childRisk);
    }
  };
  for (const c of (section as Element).children) walk(c, false);
  push();
  return parts;
}

export const viewerUrl = (rcept_no: string) => `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${rcept_no}`;

// ───── 기업 구분 (사업보고서 "중소기업 등 해당 여부") ─────
export type SizeFlags = { sme: boolean | null; midsize: boolean | null };

function flag(text: string, label: string): boolean | null {
  const m = new RegExp(`${label}\\s*해당\\s*여부\\s*[:：]?\\s*(미해당|비해당|해당\\s*없음|해당\\s*안\\s*됨|해당)`).exec(text);
  if (!m) return null;
  return m[1].replace(/\s/g, "") === "해당";
}

/** 원문 XML에서 중소기업·중견기업 해당 여부를 읽는다 (회사의 개요 표). 태그를 공백으로 바꿔 표 칸 사이를 띄운다. */
export function parseSizeFlags(xml: string): SizeFlags {
  const text = xml.replace(/<[^>]+>/g, " ").replace(/&nbsp;|&#160;|&cr;/g, " ").replace(/\s+/g, " ");
  return { sme: flag(text, "중소기업"), midsize: flag(text, "중견기업") };
}

export function classify(corpName: string, f: SizeFlags | null, reportNm = ""): { type: CompanyType; typeBasis: string } {
  if (isPublicOrg(corpName)) return { type: "공기업·공공기관", typeBasis: "공기업·공공기관 이름 목록(공공기관 지정 중 DART 사업보고서 제출 기관)" };
  const src = `사업보고서 '중소기업 등 해당 여부'${reportNm ? ` (${reportNm})` : ""}`;
  if (!f || (f.sme === null && f.midsize === null)) return { type: "확인 안 됨", typeBasis: "보고서에서 '중소기업 등 해당 여부'를 찾지 못함" };
  if (f.sme) return { type: "중소기업", typeBasis: `${src}: 중소기업 해당` };
  if (f.midsize) return { type: "중견기업", typeBasis: `${src}: 중견기업 해당` };
  if (f.sme === false && f.midsize === false) return { type: "대기업", typeBasis: `${src}: 중소기업·중견기업 모두 미해당` };
  return { type: "확인 안 됨", typeBasis: `${src}: 일부 항목만 확인됨` };
}

/** 이름만으로 구분할 때 (보고서를 받기 전) */
export function companyType(corpName: string): CompanyType {
  return isPublicOrg(corpName) ? "공기업·공공기관" : "확인 안 됨";
}

// ───── 회사 규모 (단일회사 주요계정, 직원 현황) ─────
export type AccountRow = { account_nm: string; fs_div: string; thstrm_amount: string };
const num = (s: string | undefined) => {
  const t = (s || "").replace(/[,\s]/g, "");
  return /^-?\d+$/.test(t) ? Number(t) : undefined;
};

/** 연결재무제표가 있으면 연결, 없으면 별도 기준. 매출액이 없는 금융사는 영업수익을 쓴다. */
export function parseFinancials(rows: AccountRow[]): Omit<CompanyScale, "year" | "employees"> | null {
  if (!rows.length) return null;
  const fsDiv = rows.some((r) => r.fs_div === "CFS") ? "CFS" : "OFS";
  const pick = (re: RegExp) => num(rows.find((r) => r.fs_div === fsDiv && re.test(r.account_nm.replace(/\s/g, "")))?.thstrm_amount);
  return {
    fs: fsDiv === "CFS" ? "연결" : "별도",
    revenue: pick(/^(매출액|수익\(매출액\)|영업수익|매출)$/),
    operatingIncome: pick(/^영업이익(\(손실\))?$/),
    assets: pick(/^자산총계$/),
  };
}

export type EmpRow = { fo_bbm?: string; sexdstn?: string; sm?: string };
const TOTAL = /^(합계|총계|총합계|계|전체)$/;
/** 직원 수: 전체 합계 행 → 부문별 소계(성별 합계) 행의 합 → 모든 행의 합 순서로 정한다 */
export function parseEmployees(rows: EmpRow[]): number | undefined {
  const sum = (rs: EmpRow[]) => {
    const v = rs.map((r) => num(r.sm)).filter((n): n is number => n !== undefined);
    return v.length ? v.reduce((x, y) => x + y, 0) : undefined;
  };
  const overall = rows.filter((r) => TOTAL.test((r.fo_bbm || "").trim()));
  if (overall.length) {
    const v = overall.map((r) => num(r.sm)).filter((n): n is number => n !== undefined);
    if (v.length) return Math.max(...v);
  }
  const subtotals = rows.filter((r) => TOTAL.test((r.sexdstn || "").trim()));
  if (subtotals.length) return sum(subtotals);
  return sum(rows);
}

/** 사업보고서 이름의 결산월로 사업연도를 정한다: "사업보고서 (2025.12)" → 2025 */
export function fiscalYear(report: Report | null): number {
  const m = report && /\((\d{4})\.(\d{2})\)/.exec(report.report_nm);
  if (m) return Number(m[1]);
  return new Date().getFullYear() - 1;
}

/** 없는 자료(013)는 undefined, 다른 오류는 그대로 던진다 */
async function optional<T>(f: () => Promise<T>): Promise<T | undefined> {
  try {
    return await f();
  } catch (e) {
    if (e instanceof DartError && e.code === "013") return undefined;
    throw e;
  }
}

/** 사업연도 year(없으면 그 전 해)의 주요계정과 직원 수. 둘은 따로 조회해 한쪽이 없어도 다른 쪽은 남긴다. */
export async function fetchScale(corp_code: string, year: number): Promise<CompanyScale | undefined> {
  for (const y of [year, year - 1]) {
    const q = { corp_code, bsns_year: String(y), reprt_code: "11011" };
    const fin = await optional(() => getJson<{ list?: AccountRow[] }>("fnlttSinglAcnt.json", q));
    const emp = await optional(() => getJson<{ list?: EmpRow[] }>("empSttus.json", q));
    const f = parseFinancials(fin?.list || []);
    const employees = parseEmployees(emp?.list || []);
    if (f || employees !== undefined) return { year: y, ...(f || {}), employees };
  }
  return undefined;
}

const MIN_SENTENCES = 20;
const FATAL = ["020", "800", "nokey", "010", "011", "012", "901", "network"];

/** 고유번호로 최신 정기보고서를 받아 CompanyDoc을 만든다 (구분·규모 포함). */
export async function buildCompanyDoc(corp_code: string, opts: { info?: CorpInfo; preferRcept?: Report } = {}): Promise<CompanyDoc> {
  const info = opts.info || (await companyInfo(corp_code));
  const { latest, annual } = await latestPeriodic(corp_code);
  const annualRep = annual || (opts.preferRcept?.report_nm.includes("사업보고서") ? opts.preferRcept : null);
  const tries = [latest, annual, opts.preferRcept].filter((r, i, a): r is Report => !!r && a.findIndex((x) => x?.rcept_no === r.rcept_no) === i);
  if (!tries.length) throw new DartError("013");
  let lastErr: DartError = new DartError("no_section");
  for (const rep of tries) {
    try {
      const xml = await fetchDocument(rep.rcept_no);
      const parts = extractBusinessSection(xml);
      if (!parts) throw new DartError("no_section");
      const pre = companyFromParts(parts);
      // 분기·반기보고서가 "사업보고서 참조"처럼 짧으면 사업보고서로 한 번 더 시도
      if (pre.sentences.length < MIN_SENTENCES && rep !== tries[tries.length - 1]) {
        lastErr = new DartError("no_section", `'사업의 내용' 문장이 ${pre.sentences.length}개뿐입니다.`);
        continue;
      }
      // 구분: 이 보고서에 해당 여부 표가 없으면 사업보고서에서 한 번 더 찾는다
      let flags = parseSizeFlags(xml);
      let flagReport = rep;
      if (flags.sme === null && flags.midsize === null && annualRep && annualRep.rcept_no !== rep.rcept_no && !isPublicOrg(info.corp_name)) {
        try {
          flags = parseSizeFlags(await fetchDocument(annualRep.rcept_no));
          flagReport = annualRep;
        } catch (e) {
          if (e instanceof DartError && FATAL.includes(e.code)) throw e;
        }
      }
      const { type, typeBasis } = classify(info.corp_name, flags, flagReport.report_nm.trim());
      const scale = await fetchScale(corp_code, fiscalYear(annualRep));
      return {
        companyId: `dart-${corp_code}`,
        name: info.corp_name,
        type,
        typeBasis,
        scale,
        source: { kind: "dart", rcept_no: rep.rcept_no, report_nm: rep.report_nm.trim(), url: viewerUrl(rep.rcept_no) },
        ...pre,
        region: regionOf(info.adres),
        corp: { induty_code: info.induty_code, hm_url: info.hm_url, corp_cls: info.corp_cls, adres: (info.adres || "").trim() },
      };
    } catch (e) {
      if (!(e instanceof DartError)) throw e;
      if (FATAL.includes(e.code)) throw e;
      lastErr = e;
    }
  }
  throw lastErr;
}
