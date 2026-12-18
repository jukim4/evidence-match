/**
 * 재무 수집 (12/15 Must 1). 사용자가 직접 실행한다: .env.local의 DART_API_KEY를 쓴다. Gemini는 부르지 않는다.
 *   npm run build-financials             이어서 하기 (끝난 연도 묶음·회사는 건너뜀)
 *   npm run build-financials -- --fresh  처음부터
 *
 * 1. 주요계정: 다중회사 API(fnlttMultiAcnt)로 사업연도 2015~(후보 풀 연도-1) × 100곳씩 (약 88번)
 *    연결 우선, 없으면 별도. 매출액·영업이익·당기순이익 (lib/financials.ts pickYear)
 * 2. 공시일: 회사마다 공시검색(list.json, 정기공시 사업보고서 A001, 정정본 포함 전체)에서
 *    사업연도별 최초 제출본(보고서 이름에 [기재정정] 등 대괄호 머리가 없는 것)의 접수일 (약 727번)
 * 3. data/financials/<회사>.json, data/financials/index.json (요약), 그다음 특징·라벨(data/features.json)까지 만든다.
 * 한 묶음·한 회사 끝날 때마다 data/financials/_progress.json에 저장 → DART 하루 한도 등으로 멈추면 다시 실행해 이어서.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DartError, getJson, listReports } from "../lib/dart";
import { exclusion, FIRST_YEAR, originalFilings, pickYear, type AccountRow, type CompanyFin, type Filing, type YearFin } from "../lib/financials";
import type { PoolEntry } from "../lib/pool";
import { applyAnnualFix, type RevenueFix } from "../lib/revenue-fix";
import { writeFeatures } from "./build-features";
import { loadEnv } from "./env";
import { SLEEP_MS } from "./pool-config";

const ROOT = join(__dirname, "..");
const DIR = join(ROOT, "data", "financials");
const PROGRESS = join(DIR, "_progress.json");
const BATCH = 100;
const FATAL = ["020", "800", "010", "011", "012", "901", "nokey", "network"];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Progress = {
  multi: Record<string, Record<string, YearFin>>; // companyId → 연도 → 값
  multiDone: string[]; // "연도:묶음번호"
  filings: Record<string, Record<string, Filing>>; // companyId → 연도 → 최초 제출본
};

const corpOf = (e: PoolEntry) => e.companyId.replace(/^dart-/, "");

function load(): Progress {
  if (existsSync(PROGRESS)) return JSON.parse(readFileSync(PROGRESS, "utf-8"));
  return { multi: {}, multiDone: [], filings: {} };
}
const save = (p: Progress) => writeFileSync(PROGRESS, JSON.stringify(p));

async function dart<T>(f: () => Promise<T>, empty: T): Promise<T> {
  await sleep(SLEEP_MS);
  try {
    return await f();
  } catch (e) {
    if (e instanceof DartError && e.code === "013") return empty; // 조회된 데이터 없음
    throw e;
  }
}

async function main() {
  loadEnv(ROOT);
  if (!process.env.DART_API_KEY) {
    console.error("[중단] .env.local에 DART_API_KEY를 넣어 주세요.");
    process.exit(1);
  }
  if (process.argv.includes("--fresh")) rmSync(DIR, { recursive: true, force: true });
  mkdirSync(DIR, { recursive: true });
  const poolFile = JSON.parse(readFileSync(join(ROOT, "data", "pool.json"), "utf-8")) as { year: number; companies: PoolEntry[] };
  const pool = [...poolFile.companies].sort((a, b) => a.companyId.localeCompare(b.companyId));
  const lastYear = poolFile.year - 1;
  const years = Array.from({ length: lastYear - FIRST_YEAR + 1 }, (_, i) => FIRST_YEAR + i);
  const p = load();
  const batches = Math.ceil(pool.length / BATCH);
  console.log(`후보 풀 ${pool.length}곳 · 사업연도 ${FIRST_YEAR}~${lastYear} · 주요계정 ${years.length * batches}묶음 · 공시검색 ${pool.length}곳`);

  try {
    // ── 1. 주요계정 (다중회사) ──
    for (const y of years)
      for (let b = 0; b < batches; b++) {
        const key = `${y}:${b}`;
        if (p.multiDone.includes(key)) continue;
        const part = pool.slice(b * BATCH, (b + 1) * BATCH);
        const r = await dart(
          () => getJson<{ list?: AccountRow[] }>("fnlttMultiAcnt.json", { corp_code: part.map(corpOf).join(","), bsns_year: String(y), reprt_code: "11011" }),
          { list: [] },
        );
        const byCorp = new Map<string, AccountRow[]>();
        for (const row of r.list || []) byCorp.set(row.corp_code || "", [...(byCorp.get(row.corp_code || "") || []), row]);
        let got = 0;
        for (const e of part) {
          const fin = pickYear(byCorp.get(corpOf(e)) || []);
          if (!fin) continue;
          (p.multi[e.companyId] ||= {})[String(y)] = fin;
          got++;
        }
        p.multiDone.push(key);
        save(p);
        console.log(`[주요계정] ${y}년 묶음 ${b + 1}/${batches}: ${part.length}곳 중 ${got}곳`);
      }

    // ── 2. 공시일 (최초 제출본) ──
    for (const [i, e] of pool.entries()) {
      if (p.filings[e.companyId]) continue;
      const list: Filing[] = [];
      for (let page = 1; ; page++) {
        const r = await dart(
          () =>
            listReports({
              corp_code: corpOf(e),
              bgn_de: `${FIRST_YEAR + 1}0101`,
              end_de: new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10).replace(/-/g, ""), // 오늘 (한국 날짜)
              pblntf_ty: "A",
              pblntf_detail_ty: "A001",
              last_reprt_at: "N",
              page_no: String(page),
              page_count: "100",
            }),
          { list: [], total_page: 0 },
        );
        list.push(...r.list.map((x) => ({ report_nm: x.report_nm, rcept_no: x.rcept_no, rcept_dt: x.rcept_dt })));
        if (page >= r.total_page) break;
      }
      p.filings[e.companyId] = Object.fromEntries(Object.entries(originalFilings(list)).map(([y, f]) => [y, f]));
      save(p);
      if ((i + 1) % 50 === 0 || i + 1 === pool.length) console.log(`[공시일] ${i + 1}/${pool.length}곳`);
    }
  } catch (err) {
    if (err instanceof DartError && FATAL.includes(err.code)) {
      console.log(`\n[멈춤] DART ${err.code}: ${err.message}`);
      console.log("끝난 부분은 저장했습니다. 같은 명령을 다시 실행하면 이어서 합니다.");
      process.exitCode = 2;
      return;
    }
    throw err;
  }

  // ── 3. 회사별 파일 ── (12/18: data/revenue-fix.json이 있으면 주요계정에 없던 매출을 같은 규칙으로 채운다, npm run fix-revenue)
  const fixPath = join(ROOT, "data", "revenue-fix.json");
  const fix: RevenueFix | null = existsSync(fixPath) ? JSON.parse(readFileSync(fixPath, "utf-8")) : null;
  const companies: CompanyFin[] = [];
  for (const e of pool) {
    const yrs: CompanyFin["years"] = {};
    for (const [y, fin] of Object.entries(p.multi[e.companyId] || {})) {
      const f = p.filings[e.companyId]?.[y];
      yrs[y] = { ...fin, filed: f?.rcept_dt || null, report_nm: f?.report_nm || null, rcept_no: f?.rcept_no || null };
    }
    const c: CompanyFin = applyAnnualFix({ companyId: e.companyId, name: e.name, induty_code: e.induty_code, years: yrs }, fix);
    const ex = exclusion(c);
    if (ex) c.excluded = ex;
    writeFileSync(join(DIR, `${e.companyId}.json`), JSON.stringify(c));
    companies.push(c);
  }

  // ── 요약 ──
  const kept = companies.filter((c) => !c.excluded);
  const excluded = companies.filter((c) => c.excluded);
  const none = companies.filter((c) => !Object.keys(c.years).length);
  const perYear = years.map((y) => {
    const ys = kept.map((c) => c.years[String(y)]).filter(Boolean);
    return {
      year: y,
      rows: ys.length,
      revenue: ys.filter((x) => x.revenue !== null).length,
      operatingIncome: ys.filter((x) => x.operatingIncome !== null).length,
      netIncome: ys.filter((x) => x.netIncome !== null).length,
      filed: ys.filter((x) => x.filed).length,
      consolidated: ys.filter((x) => x.fs === "연결").length,
    };
  });
  const index = {
    builtAt: new Date().toISOString(),
    poolYear: poolFile.year,
    years,
    companies: companies.length,
    kept: kept.length,
    excluded: excluded.map((c) => ({ companyId: c.companyId, name: c.name, induty_code: c.induty_code, why: c.excluded })),
    noData: none.map((c) => ({ companyId: c.companyId, name: c.name })),
    perYear,
  };
  writeFileSync(join(DIR, "index.json"), JSON.stringify(index, null, 1));

  console.log(`\n===== 재무 수집 결과 =====`);
  console.log(`회사 ${companies.length}곳 · 예측 대상 ${kept.length}곳 · 제외 ${excluded.length}곳("매출액 계정 없음(금융업)") · 주요계정이 한 해도 없는 곳 ${none.length}곳`);
  if (excluded.length) console.log(`제외: ${excluded.map((c) => `${c.name}(${c.induty_code})`).join(", ")}`);
  console.log("\n사업연도  행  매출액  영업이익  순이익  공시일  연결");
  for (const r of perYear)
    console.log(`${r.year}     ${String(r.rows).padStart(3)}  ${String(r.revenue).padStart(5)}  ${String(r.operatingIncome).padStart(7)}  ${String(r.netIncome).padStart(6)}  ${String(r.filed).padStart(5)}  ${String(r.consolidated).padStart(4)}`);

  // ── 4. 특징·라벨 (키 없이 다시 만들 수 있음: npm run build-features) ──
  writeFeatures(kept, years);
}

main().catch((e) => {
  console.error("\n[중단]", e instanceof Error ? e.message : e);
  process.exit(1);
});
