/**
 * 분기·반기 보고서 주요계정 수집 (12/15). 사용자가 직접 실행한다: .env.local의 DART_API_KEY를 쓴다. Gemini는 부르지 않는다.
 *   npm run build-quarterly                     1분기(11013), 이어서 하기
 *   npm run build-quarterly -- --reprt 11012    반기 / --reprt 11014 3분기
 *   npm run build-quarterly -- --fresh          그 보고서 종류만 처음부터
 *
 * 1. 주요계정: 다중회사 API(fnlttMultiAcnt)로 2015~(후보 풀 연도) × 100곳씩 (약 96번).
 *    같은 응답의 손익계산서 행(매출액·영업이익·순이익)과 재무상태표 행(자산총계·부채총계·자본총계)을 연결·별도 둘 다 저장.
 *    숫자는 정정 반영 숫자이고, 시점은 최초 제출일 기준이다.
 * 2. 공시일: 회사마다 공시검색(list.json, 분기보고서 A003 / 반기보고서 A002, 정정본 포함 전체)에서
 *    기간별 최초 제출본(보고서 이름에 대괄호 머리가 없는 것)의 접수일 (약 727번).
 * 3. data/quarterly/<reprt>/<회사>.json, index.json. 1분기·3분기면 이어서 1분기 모드 특징(data/features-q1.json)까지 만든다.
 *    (12/16) 3분기(11014)는 3분기 시점 모델용이 아니라 1분기 모드의 "직전 4분기 매출 증가율" 재료로만 쓴다.
 * 한 묶음·한 회사 끝날 때마다 data/quarterly/<reprt>/_progress.json에 저장 → 멈추면 같은 명령으로 이어서.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DartError, getJson, listReports } from "../lib/dart";
import type { Filing } from "../lib/financials";
import type { PoolEntry } from "../lib/pool";
import { isReprt, originalQuarterFilings, pickQuarter, REPRT, type QPeriod, type QuarterFin, type QuarterRow, type Reprt } from "../lib/quarterly";
import { applyQ1Fix, type RevenueFix } from "../lib/revenue-fix";
import { writeFeaturesQ1 } from "./build-features-q1";
import { loadEnv } from "./env";
import { SLEEP_MS } from "./pool-config";

const ROOT = join(__dirname, "..");
const FIRST = 2015;
const BATCH = 100;
const FATAL = ["020", "800", "010", "011", "012", "901", "nokey", "network"];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const corpOf = (e: PoolEntry) => e.companyId.replace(/^dart-/, "");

type Progress = {
  multi: Record<string, Record<string, QPeriod>>; // companyId → 연도 → 값
  multiDone: string[]; // "연도:묶음번호"
  filings: Record<string, Record<string, Filing>>; // companyId → 연도 → 최초 제출본
};

async function dart<T>(f: () => Promise<T>, empty: T): Promise<T> {
  await sleep(SLEEP_MS);
  try {
    return await f();
  } catch (e) {
    if (e instanceof DartError && e.code === "013") return empty; // 조회된 데이터 없음
    throw e;
  }
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const reprtArg = arg("--reprt") || "11013";
  if (!isReprt(reprtArg)) {
    console.error(`[중단] --reprt는 11013(1분기), 11012(반기), 11014(3분기) 중 하나입니다: ${reprtArg}`);
    process.exit(1);
  }
  const reprt: Reprt = reprtArg;
  const R = REPRT[reprt];
  loadEnv(ROOT);
  if (!process.env.DART_API_KEY) {
    console.error("[중단] .env.local에 DART_API_KEY를 넣어 주세요.");
    process.exit(1);
  }
  const DIR = join(ROOT, "data", "quarterly", reprt);
  const PROGRESS = join(DIR, "_progress.json");
  if (process.argv.includes("--fresh")) rmSync(DIR, { recursive: true, force: true });
  mkdirSync(DIR, { recursive: true });
  const poolFile = JSON.parse(readFileSync(join(ROOT, "data", "pool.json"), "utf-8")) as { year: number; companies: PoolEntry[] };
  const pool = [...poolFile.companies].sort((a, b) => a.companyId.localeCompare(b.companyId));
  const years = Array.from({ length: poolFile.year - FIRST + 1 }, (_, i) => FIRST + i);
  const p: Progress = existsSync(PROGRESS) ? JSON.parse(readFileSync(PROGRESS, "utf-8")) : { multi: {}, multiDone: [], filings: {} };
  const save = () => writeFileSync(PROGRESS, JSON.stringify(p));
  const batches = Math.ceil(pool.length / BATCH);
  console.log(`${R.name}(${reprt}) · 후보 풀 ${pool.length}곳 · ${years[0]}~${years[years.length - 1]} · 주요계정 ${years.length * batches}묶음 · 공시검색 ${pool.length}곳`);

  try {
    // ── 1. 주요계정 (다중회사) ──
    for (const y of years)
      for (let b = 0; b < batches; b++) {
        const key = `${y}:${b}`;
        if (p.multiDone.includes(key)) continue;
        const part = pool.slice(b * BATCH, (b + 1) * BATCH);
        const r = await dart(
          () => getJson<{ list?: QuarterRow[] }>("fnlttMultiAcnt.json", { corp_code: part.map(corpOf).join(","), bsns_year: String(y), reprt_code: reprt }),
          { list: [] },
        );
        const byCorp = new Map<string, QuarterRow[]>();
        for (const row of r.list || []) byCorp.set(row.corp_code || "", [...(byCorp.get(row.corp_code || "") || []), row]);
        let got = 0;
        for (const e of part) {
          const v = pickQuarter(byCorp.get(corpOf(e)) || []);
          if (!v) continue;
          (p.multi[e.companyId] ||= {})[String(y)] = v;
          got++;
        }
        p.multiDone.push(key);
        save();
        console.log(`[주요계정 ${R.name}] ${y}년 묶음 ${b + 1}/${batches}: ${part.length}곳 중 ${got}곳`);
      }

    // ── 2. 공시일 (최초 제출본) ──
    const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10).replace(/-/g, ""); // 한국 날짜
    for (const [i, e] of pool.entries()) {
      if (p.filings[e.companyId]) continue;
      const list: Filing[] = [];
      for (let page = 1; ; page++) {
        const r = await dart(
          () =>
            listReports({
              corp_code: corpOf(e),
              bgn_de: `${FIRST}0101`,
              end_de: today,
              pblntf_ty: "A",
              pblntf_detail_ty: R.detail,
              last_reprt_at: "N",
              page_no: String(page),
              page_count: "100",
            }),
          { list: [], total_page: 0 },
        );
        list.push(...r.list.map((x) => ({ report_nm: x.report_nm, rcept_no: x.rcept_no, rcept_dt: x.rcept_dt })));
        if (page >= r.total_page) break;
      }
      p.filings[e.companyId] = Object.fromEntries(Object.entries(originalQuarterFilings(list, reprt)));
      save();
      if ((i + 1) % 50 === 0 || i + 1 === pool.length) console.log(`[공시일 ${R.name}] ${i + 1}/${pool.length}곳`);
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

  // ── 3. 회사별 파일 ── (12/18: 1분기는 data/revenue-fix.json이 있으면 주요계정에 없던 매출을 같은 규칙으로 채운다, npm run fix-revenue)
  const fixPath = join(ROOT, "data", "revenue-fix.json");
  const fix: RevenueFix | null = reprt === "11013" && existsSync(fixPath) ? JSON.parse(readFileSync(fixPath, "utf-8")) : null;
  const out: QuarterFin[] = [];
  for (const e of pool) {
    const periods: QuarterFin["periods"] = {};
    for (const [y, v] of Object.entries(p.multi[e.companyId] || {})) {
      const f = p.filings[e.companyId]?.[y];
      periods[y] = { ...v, filed: f?.rcept_dt || null, report_nm: f?.report_nm || null, rcept_no: f?.rcept_no || null };
    }
    const q: QuarterFin = applyQ1Fix({ companyId: e.companyId, name: e.name, induty_code: e.induty_code, reprt, periods }, fix);
    writeFileSync(join(DIR, `${e.companyId}.json`), JSON.stringify(q));
    out.push(q);
  }
  const perYear = years.map((y) => {
    const ps = out.map((q) => q.periods[String(y)]).filter(Boolean);
    const acc = (x: (typeof ps)[number]) => x.CFS || x.OFS;
    return {
      year: y,
      rows: ps.length,
      revenue: ps.filter((x) => acc(x)?.revenue != null).length,
      assets: ps.filter((x) => acc(x)?.assets != null).length,
      liabilities: ps.filter((x) => acc(x)?.liabilities != null).length,
      equity: ps.filter((x) => acc(x)?.equity != null).length,
      filed: ps.filter((x) => x.filed).length,
      consolidated: ps.filter((x) => x.CFS).length,
    };
  });
  writeFileSync(join(DIR, "index.json"), JSON.stringify({ builtAt: new Date().toISOString(), reprt, poolYear: poolFile.year, years, companies: out.length, perYear }, null, 1));
  console.log(`\n===== ${R.name} 수집 결과 (data/quarterly/${reprt}/) =====`);
  console.log(`회사 ${out.length}곳 · 한 기간도 없는 곳 ${out.filter((q) => !Object.keys(q.periods).length).length}곳`);
  console.log("연도   행  매출액  자산총계  부채총계  자본총계  공시일  연결");
  for (const r of perYear)
    console.log(
      `${r.year}  ${String(r.rows).padStart(3)}  ${String(r.revenue).padStart(5)}  ${String(r.assets).padStart(7)}  ${String(r.liabilities).padStart(7)}  ${String(r.equity).padStart(7)}  ${String(r.filed).padStart(5)}  ${String(r.consolidated).padStart(4)}`,
    );

  // ── 4. 1분기·3분기면 1분기 모드 특징까지 (키 없이 다시 만들 수 있음: npm run build-features-q1) ──
  if (reprt === "11014") {
    const ps = out.flatMap((q) => Object.values(q.periods));
    const acc = (x: (typeof ps)[number]) => x.CFS || x.OFS;
    console.log(`3분기 누적 매출(thstrm_add_amount)이 있는 기간: ${ps.filter((x) => acc(x)?.revenue_add != null).length}/${ps.length}`);
  }
  if (reprt === "11013" || (reprt === "11014" && existsSync(join(ROOT, "data", "quarterly", "11013", "index.json")))) writeFeaturesQ1();
}

main().catch((e) => {
  console.error("\n[중단]", e instanceof Error ? e.message : e);
  process.exit(1);
});
