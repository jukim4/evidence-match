/**
 * 매출 보충 수집 (12/18 사용자 결정, B안). 사용자가 직접 실행한다: .env.local의 DART_API_KEY를 쓴다.
 *   npm run fix-revenue
 * 1. 대상: 지금 저장값에서 매출이 빈 회사·연도 (= 다중회사 주요계정 응답에 매출 행이 없던 곳). 사업보고서(연결/별도 저장 기준)와 1분기 보고서(CFS·OFS 각각).
 *    모든 해에 매출이 없어 이미 금융업으로 제외한 21곳은 부르지 않는다.
 * 2. 전체 재무제표(fnlttSinglAcntAll)를 받아 손익계산서에서 매출 이름 목록(lib/revenue-fix.ts REVENUE_NAMES)에 맞는 첫 줄을 매출로 쓴다.
 *    받은 결과는 data/revenue-fix.json에 남긴다 (찾지 못한 곳도 첫 줄 이름과 함께). 멈추면 같은 명령으로 이어서 한다.
 *    다시 실행하면 매출을 찾은 곳은 건너뛰고, 찾지 못한 곳만 다시 받는다 (이름 목록을 바꾼 뒤 다시 실행하는 경우).
 * 3. data/financials/*.json, data/quarterly/11013/*.json에 채우고(revenueFrom 표시), 금융업 제외 규칙(업종 64~66 중 매출 없는 해가 있으면 제외)을 다시 적용한다.
 * 4. 이어서 1분기 모드 특징·라벨(data/features-q1.json)과 카드 자료(data/card-q1.json)를 다시 만든다. 모델 학습은 하지 않는다 (npm run train-q1x -- --refit).
 *    연간 모드 data/features.json(연간만 54.9% 재현용 보관)은 다시 만들지 않는다.
 * 호출 약 350번, 150ms 간격.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DartError, getJson } from "../lib/dart";
import { exclusion, NO_REVENUE, type CompanyFin } from "../lib/financials";
import type { QuarterFin } from "../lib/quarterly";
import { applyAnnualFix, applyQ1Fix, pickRevenue, type AllRow, type RevenueFix } from "../lib/revenue-fix";
import { writeFeaturesQ1 } from "./build-features-q1";
import { loadEnv } from "./env";
import { SLEEP_MS } from "./pool-config";

const ROOT = join(__dirname, "..");
const FIN = join(ROOT, "data", "financials");
const Q1 = join(ROOT, "data", "quarterly", "11013");
const FIX = join(ROOT, "data", "revenue-fix.json");
const FATAL = ["020", "800", "010", "011", "012", "901", "nokey", "network"];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const files = (dir: string) => readdirSync(dir).filter((f) => /^dart-\d{8}\.json$/.test(f));

async function all(corp: string, year: string, reprt: string, div: "CFS" | "OFS"): Promise<AllRow[]> {
  await sleep(SLEEP_MS);
  try {
    return (await getJson<{ list?: AllRow[] }>("fnlttSinglAcntAll.json", { corp_code: corp, bsns_year: year, reprt_code: reprt, fs_div: div })).list || [];
  } catch (e) {
    if (e instanceof DartError && e.code === "013") return []; // 조회된 데이터 없음
    throw e;
  }
}

async function main() {
  loadEnv(ROOT);
  if (!process.env.DART_API_KEY) {
    console.error("[중단] .env.local에 DART_API_KEY를 넣어 주세요.");
    process.exit(1);
  }
  const fix: RevenueFix = existsSync(FIX) ? JSON.parse(readFileSync(FIX, "utf-8")) : { annual: {}, q1: {} };
  const save = () => writeFileSync(FIX, JSON.stringify({ builtAt: new Date().toISOString(), names: "lib/revenue-fix.ts REVENUE_NAMES", ...fix }, null, 1));
  const fins = files(FIN).map((f) => JSON.parse(readFileSync(join(FIN, f), "utf-8")) as CompanyFin);
  const allNull = new Set(fins.filter((c) => c.excluded === NO_REVENUE).map((c) => c.companyId));

  // 대상 (이미 받은 것은 건너뜀)
  const jobs: { kind: "annual" | "q1"; id: string; year: string; div: "CFS" | "OFS" }[] = [];
  for (const c of fins) {
    if (allNull.has(c.companyId)) continue;
    for (const [y, v] of Object.entries(c.years)) if (v.revenue === null && !(fix.annual[c.companyId]?.[y]?.amount != null)) jobs.push({ kind: "annual", id: c.companyId, year: y, div: v.fs === "연결" ? "CFS" : "OFS" });
  }
  const qs = files(Q1).map((f) => JSON.parse(readFileSync(join(Q1, f), "utf-8")) as QuarterFin);
  for (const q of qs) {
    if (allNull.has(q.companyId)) continue;
    for (const [y, p] of Object.entries(q.periods))
      for (const div of ["CFS", "OFS"] as const) if (p[div] && p[div]!.revenue === null && !(fix.q1[q.companyId]?.[y]?.[div]?.amount != null)) jobs.push({ kind: "q1", id: q.companyId, year: y, div });
  }
  console.log(`전체 재무제표 받을 곳: 사업보고서 ${jobs.filter((j) => j.kind === "annual").length} · 1분기 ${jobs.filter((j) => j.kind === "q1").length} (이미 매출을 찾은 것 제외, 못 찾은 것은 이름 목록이 바뀌었을 수 있어 다시 받음)`);

  try {
    for (const [i, j] of jobs.entries()) {
      const e = pickRevenue(await all(j.id.replace(/^dart-/, ""), j.year, j.kind === "annual" ? "11011" : "11013", j.div), j.div);
      if (j.kind === "annual") (fix.annual[j.id] ||= {})[j.year] = e;
      else ((fix.q1[j.id] ||= {})[j.year] ||= {})[j.div] = e;
      if ((i + 1) % 25 === 0 || i + 1 === jobs.length) {
        save();
        console.log(`  ${i + 1}/${jobs.length}`);
      }
    }
  } catch (err) {
    save();
    if (err instanceof DartError && FATAL.includes(err.code)) {
      console.log(`\n[멈춤] DART ${err.code}: ${err.message}. 받은 부분은 data/revenue-fix.json에 저장했습니다. 같은 명령으로 이어서 합니다.`);
      process.exitCode = 2;
      return;
    }
    throw err;
  }
  save();

  // 채우기 + 금융업 제외 규칙
  let fa = 0;
  const before = new Map(fins.map((c) => [c.companyId, c.excluded]));
  const after: CompanyFin[] = [];
  for (const c0 of fins) {
    const c = applyAnnualFix(c0, fix);
    fa += Object.keys(c.years).filter((y) => c.years[y].revenueFrom && !c0.years[y].revenueFrom).length;
    const { excluded: _old, ...rest } = c; // eslint-disable-line @typescript-eslint/no-unused-vars
    const ex = exclusion(rest);
    const out: CompanyFin = ex ? { ...rest, excluded: ex } : rest;
    writeFileSync(join(FIN, `${c.companyId}.json`), JSON.stringify(out));
    after.push(out);
  }
  let fq = 0;
  for (const q0 of qs) {
    const q = applyQ1Fix(q0, fix);
    if (q !== q0) {
      fq += Object.values(q.periods).filter((p) => p.revenueFrom).length - Object.values(q0.periods).filter((p) => p.revenueFrom).length;
      writeFileSync(join(Q1, `${q.companyId}.json`), JSON.stringify(q));
    }
  }
  const idxPath = join(FIN, "index.json");
  const idx = JSON.parse(readFileSync(idxPath, "utf-8"));
  const kept = after.filter((c) => !c.excluded);
  idx.kept = kept.length;
  idx.excluded = after.filter((c) => c.excluded).map((c) => ({ companyId: c.companyId, name: c.name, induty_code: c.induty_code, why: c.excluded }));
  idx.revenueFix = { builtAt: new Date().toISOString(), annualFilled: fa, q1PeriodsFilled: fq };
  for (const r of idx.perYear || []) r.revenue = kept.map((c) => c.years[String(r.year)]).filter((x) => x && x.revenue !== null).length;
  writeFileSync(idxPath, JSON.stringify(idx, null, 1));

  const miss = (xs: [string, string, string, { amount: number | null; first: string | null }][]) => xs.filter(([, , , e]) => e.amount === null);
  const name = new Map(fins.map((c) => [c.companyId, c.name]));
  const annualAll = Object.entries(fix.annual).flatMap(([id, ys]) => Object.entries(ys).map(([y, e]) => [id, y, e.div, e] as [string, string, string, typeof e]));
  const q1All = Object.entries(fix.q1).flatMap(([id, ys]) => Object.entries(ys).flatMap(([y, ds]) => Object.entries(ds).map(([d, e]) => [id, y, d, e!] as [string, string, string, NonNullable<typeof e>])));
  console.log(`\n===== 매출 보충 =====`);
  console.log(`사업보고서: 받은 ${annualAll.length}건 · 채운 회사·연도 ${fa} · 이름 목록에 맞는 줄 없음 ${miss(annualAll).length}`);
  console.log(`1분기: 받은 ${q1All.length}건 · 채운 기간 ${fq} · 이름 목록에 맞는 줄 없음 ${miss(q1All).length}`);
  for (const [id, y, d, e] of [...miss(annualAll), ...miss(q1All)].slice(0, 30)) console.log(`  없음: ${name.get(id)} ${y} ${d} (손익 첫 줄 ${e.first ?? "응답 없음"})`);
  const newly = after.filter((c) => c.excluded && !before.get(c.companyId));
  console.log(`제외: ${after.filter((c) => c.excluded).length}곳 (새로 제외 ${newly.length}곳: ${newly.map((c) => `${c.name}(${c.induty_code})`).join(", ") || "없음"})`);
  const back = after.filter((c) => !c.excluded && before.get(c.companyId));
  if (back.length) console.log(`제외에서 빠진 곳: ${back.map((c) => c.name).join(", ")}`);

  console.log("\n1분기 모드 특징·라벨과 카드 자료를 다시 만듭니다.");
  writeFeaturesQ1();
}

main().catch((e) => {
  console.error("\n[중단]", e instanceof Error ? e.message : e);
  process.exit(1);
});
