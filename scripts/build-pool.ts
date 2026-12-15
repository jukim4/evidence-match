/**
 * 후보 풀 만들기 (배포 전, AI 호출 0회). 기준은 scripts/pool-config.ts.
 *   npm run build-pool                 이어서 하기 (중단된 곳부터)
 *   npm run build-pool -- --fresh      처음부터 다시
 *   npm run build-pool -- --limit 20   앞에서 20곳만 (시험용)
 *   npm run build-pool -- --year 2026  공시검색 연도 지정 (기본: 올해)
 *   npm run build-pool -- --offline    DART를 부르지 않고 이미 받은 회사만 다시 정리 (제외 규칙·구분·위치 보정, 목록·보고서 다시 쓰기)
 *
 * 1. 공시검색: 그해 3/1~5/31 사업보고서(A001) 제출 회사. 유가증권(Y) 전체 + 공기업 이름 목록과 같은 기타법인(E)
 * 2. 회사마다 기업개황(업종) → 최신 정기보고서 원문 → "사업의 내용" 전처리 + 중소·중견 해당 여부 → 재무·직원 수
 * 3. 한 곳 끝날 때마다 data/companies/<id>.json.gz 저장, data/pool-progress.json에 기록 (중단돼도 이어서)
 * 4. 끝나면 data/pool.json(목록), data/pool-text.json.gz(1차 거르기용 묶음 글), data/pool-report.md(결과 보고)
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { buildCompanyDoc, classify, companyInfo, DartError, listReports, type Report } from "../lib/dart";
import { industryName, scaleLine } from "../lib/format";
import { regionLabel, regionOf, SIDO_SHORT } from "../lib/region";
import { docPath, type PoolEntry } from "../lib/pool";
import { bareName, isPublicOrg, PUBLIC_ORGS } from "../lib/public-orgs";
import { COMPANY_TYPES, type CompanyDoc } from "../lib/types";
import { loadEnv } from "./env";
import { FILING_WINDOW, isInvestmentVehicle, SLEEP_MS } from "./pool-config";

const ROOT = join(__dirname, "..");
const DATA = join(ROOT, "data");
const PROGRESS = join(DATA, "pool-progress.json");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const FATAL = ["020", "800", "010", "011", "012", "901", "nokey", "network"];

type Done = { name: string; ok: boolean; note: string; entry?: PoolEntry };
type Progress = { year: number; startedAt: string; done: Record<string, Done>; listed?: { Y: number; E: number } };

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function annualFilers(corp_cls: "Y" | "E", year: number): Promise<Report[]> {
  const out: Report[] = [];
  for (let page = 1; ; page++) {
    const { list, total_page } = await listReports({
      bgn_de: `${year}${FILING_WINDOW.from}`,
      end_de: `${year}${FILING_WINDOW.to}`,
      pblntf_ty: "A",
      pblntf_detail_ty: "A001",
      corp_cls,
      last_reprt_at: "Y",
      page_no: String(page),
      page_count: "100",
    });
    out.push(...list.filter((r) => r.report_nm.includes("사업보고서")));
    if (page >= total_page) break;
    await sleep(SLEEP_MS);
  }
  const seen = new Map<string, Report>(); // 회사당 최신 1건
  for (const r of out) if (!seen.has(r.corp_code) || seen.get(r.corp_code)!.rcept_no < r.rcept_no) seen.set(r.corp_code, r);
  return [...seen.values()];
}

function entryOf(doc: CompanyDoc): PoolEntry {
  return {
    companyId: doc.companyId,
    name: doc.name,
    type: doc.type,
    typeBasis: doc.typeBasis,
    scale: doc.scale,
    region: doc.region ?? null,
    adres: doc.corp?.adres || "",
    induty_code: doc.corp?.induty_code || "",
    report_nm: doc.source.report_nm,
    rcept_no: doc.source.rcept_no,
    sentences: doc.sentences.length,
    chunks: doc.chunks.length,
  };
}

function saveProgress(p: Progress) {
  writeFileSync(PROGRESS, JSON.stringify(p));
}

async function main() {
  loadEnv(ROOT);
  const offline = process.argv.includes("--offline");
  if (!offline && !process.env.DART_API_KEY) {
    console.error("[중단] .env.local에 DART_API_KEY를 넣어 주세요.");
    process.exit(1);
  }
  const year = Number(arg("year")) || new Date().getFullYear();
  const limit = Number(arg("limit")) || Infinity;
  const fresh = process.argv.includes("--fresh");

  mkdirSync(join(DATA, "companies"), { recursive: true });
  let progress: Progress = { year, startedAt: new Date().toISOString(), done: {} };
  if (!fresh && existsSync(PROGRESS)) {
    const prev = JSON.parse(readFileSync(PROGRESS, "utf-8")) as Progress;
    if (prev.year === year) progress = prev;
  }
  if (offline) return finalize(progress, year, null);
  if (fresh || !Object.keys(progress.done).length) {
    rmSync(join(DATA, "companies"), { recursive: true, force: true });
    mkdirSync(join(DATA, "companies"), { recursive: true });
    progress = { year, startedAt: new Date().toISOString(), done: {} };
  }

  console.log(`공시검색: ${year}${FILING_WINDOW.from}~${year}${FILING_WINDOW.to} 사업보고서`);
  const listedY = await annualFilers("Y", year);
  const listedE = await annualFilers("E", year);
  progress.listed = { Y: listedY.length, E: listedE.length };
  const all = [...listedY, ...listedE.filter((r) => isPublicOrg(r.corp_name))];
  // 이미 받은 회사는 정식 이름으로도 본다
  const vehicle = (r: Report) => isInvestmentVehicle(r.corp_name, progress.done[r.corp_code]?.name);
  const excluded = all.filter(vehicle);
  const targets = all.filter((r) => !vehicle(r)).slice(0, limit);
  const todo = targets.filter((r) => !progress.done[r.corp_code]);
  console.log(`  유가증권(Y) ${listedY.length}곳 + 기타법인 중 공기업 ${listedE.filter((r) => isPublicOrg(r.corp_name)).length}곳 → 투자상품 ${excluded.length}곳 제외 → 대상 ${targets.length}곳`);
  console.log(`  이미 처리 ${targets.length - todo.length}곳, 이번에 처리 ${todo.length}곳\n`);

  let stopped: string | null = null;
  for (const [i, r] of todo.entries()) {
    const tag = `[${i + 1}/${todo.length}]`;
    try {
      const info = await companyInfo(r.corp_code);
      await sleep(SLEEP_MS);
      if (isInvestmentVehicle(info.corp_name)) {
        // 줄임 이름으로는 몰랐던 투자상품: 기록만 하고 받지 않는다 (다음 실행부터 제외 목록에 들어감)
        progress.done[r.corp_code] = { name: info.corp_name, ok: false, note: "직원 없는 투자상품이라 제외" };
        excluded.push(r);
        console.log(`${tag} - ${info.corp_name} · 투자상품이라 제외`);
        saveProgress(progress);
        continue;
      }
      const doc = await buildCompanyDoc(r.corp_code, { info, preferRcept: r });
      if (doc.sentences.length < 3) throw new DartError("no_section", `'사업의 내용' 문장 ${doc.sentences.length}개`);
      writeFileSync(docPath(DATA, doc.companyId), gzipSync(JSON.stringify(doc)));
      const entry = entryOf(doc);
      progress.done[r.corp_code] = { name: doc.name, ok: true, note: `${doc.source.report_nm} · 문장 ${doc.sentences.length}`, entry };
      console.log(`${tag} ✓ ${doc.name} · ${doc.type} · ${regionLabel(doc.region) || "위치 확인 안 됨"} · ${scaleLine(doc.scale)} · 문장 ${doc.sentences.length}`);
    } catch (e) {
      if (e instanceof DartError && FATAL.includes(e.code)) {
        stopped = e.message;
        break;
      }
      const msg = e instanceof Error ? e.message : String(e);
      progress.done[r.corp_code] = { name: r.corp_name, ok: false, note: msg };
      console.log(`${tag} ✗ ${r.corp_name} · ${msg}`);
    }
    saveProgress(progress);
    await sleep(SLEEP_MS);
  }
  saveProgress(progress);
  if (stopped) {
    console.error(`\n[중단] ${stopped}\n지금까지 처리한 곳은 저장했습니다. 다시 npm run build-pool을 실행하면 이어서 합니다.`);
    process.exit(1);
  }
  const excludedCodes = new Set(excluded.map((r) => r.corp_code));
  await finalize(progress, year, {
    targets: new Set(targets.filter((r) => !excludedCodes.has(r.corp_code)).map((r) => r.corp_code)),
    excluded: excluded.map((r) => progress.done[r.corp_code]?.name || r.corp_name),
  });
}

/** 받은 회사로 결과 파일을 쓴다. run이 null이면(--offline) 진행 기록의 회사 전체에서 투자상품만 뺀다. */
async function finalize(progress: Progress, year: number, run: { targets: Set<string>; excluded: string[] } | null) {
  const allRows = Object.entries(progress.done);
  if (!allRows.length) {
    console.error("[중단] 받은 회사가 없습니다. 먼저 npm run build-pool을 실행하세요.");
    process.exit(1);
  }
  const excludedNames = run ? run.excluded : allRows.filter(([, d]) => isInvestmentVehicle(d.name)).map(([, d]) => d.name);
  const rows = run ? allRows.filter(([code]) => run.targets.has(code)) : allRows.filter(([, d]) => !isInvestmentVehicle(d.name));
  const listed = (k: "Y" | "E") => (progress.listed ? `${progress.listed[k]}곳` : "기록 없음");

  // 이미 받은 회사에 지금 규칙을 다시 적용: 공기업 이름 비교, 주소 → 지역 (DART 호출 없음)
  let fixed = 0;
  for (const [code, d] of rows) {
    if (!d.entry) continue;
    const path = docPath(DATA, d.entry.companyId);
    if (!existsSync(path)) continue;
    const doc = JSON.parse(gunzipSync(readFileSync(path)).toString("utf-8")) as CompanyDoc;
    let changed = false;
    if (isPublicOrg(doc.name) && doc.type !== "공기업·공공기관") {
      Object.assign(doc, classify(doc.name, null));
      changed = true;
    }
    const region = regionOf(doc.corp?.adres) ?? null;
    if (JSON.stringify(region) !== JSON.stringify(doc.region ?? null)) {
      doc.region = region;
      changed = true;
    }
    if (changed) {
      writeFileSync(path, gzipSync(JSON.stringify(doc)));
      progress.done[code] = { ...d, entry: entryOf(doc) };
      fixed++;
    }
  }
  saveProgress(progress);
  if (fixed) console.log(`이미 받은 회사 ${fixed}곳의 구분·위치를 지금 규칙으로 고침`);
  const missing: string[] = [];
  const entries = rows
    .map(([code]) => progress.done[code].entry)
    .filter((e): e is PoolEntry => !!e)
    .filter((e) => existsSync(docPath(DATA, e.companyId)) || (missing.push(e.name), false))
    .sort((a, b) => a.name.localeCompare(b.name, "ko"));
  if (missing.length) console.log(`파일이 없어 뺀 회사 ${missing.length}곳: ${missing.join(", ")} (--fresh로 다시 받으면 들어감)`);
  // 대상에서 빠진 회사(투자상품, 이전 실행분)의 파일은 지운다
  const keep = new Set(entries.map((e) => `${e.companyId}.json.gz`));
  for (const f of readdirSync(join(DATA, "companies"))) if (f.endsWith(".json.gz") && !keep.has(f)) rmSync(join(DATA, "companies", f));
  writeFileSync(join(DATA, "pool.json"), JSON.stringify({ builtAt: new Date().toISOString(), year, companies: entries }));

  // 1차 거르기용: 회사별 묶음 글(소문자)을 한 파일로 (서버가 첫 요청 때 한 번만 읽는다)
  const texts: Record<string, string[]> = {};
  for (const e of entries) {
    const d = JSON.parse(gunzipSync(readFileSync(docPath(DATA, e.companyId))).toString("utf-8")) as CompanyDoc;
    const byId = new Map(d.sentences.map((s) => [s.id, s.text]));
    texts[e.companyId] = d.chunks.map((ids) => ids.map((id) => byId.get(id) || "").join("\n").toLowerCase());
  }
  writeFileSync(join(DATA, "pool-text.json.gz"), gzipSync(JSON.stringify(texts)));

  // ── 보고 ──
  const ok = rows.filter(([, d]) => d.ok).length;
  const count = (f: (e: PoolEntry) => boolean) => entries.filter(f).length;
  const byIndustry = new Map<string, number>();
  for (const e of entries) {
    const k = industryName(e.induty_code) || `기타(${e.induty_code || "코드 없음"})`;
    byIndustry.set(k, (byIndustry.get(k) || 0) + 1);
  }
  const foundPublic = new Set(entries.filter((e) => e.type === "공기업·공공기관").map((e) => bareName(e.name)));
  const missingPublic = PUBLIC_ORGS.filter((n) => !foundPublic.has(n));
  const md = [
    `# 후보 풀 생성 결과 (${new Date().toLocaleString("ko-KR")})`,
    "",
    "## 기준",
    `- ${year}.${FILING_WINDOW.from.slice(0, 2)}.${FILING_WINDOW.from.slice(2)}~${year}.${FILING_WINDOW.to.slice(0, 2)}.${FILING_WINDOW.to.slice(2)}에 사업보고서를 낸 유가증권시장 상장사 전체 + 공기업·공공기관 이름 목록(lib/public-orgs.ts)에 있는 기타법인`,
    "- 직원이 없는 투자상품(리츠·스팩·선박투자회사·인프라 투융자회사)은 채용이 없으므로 이름으로 거른다",
    "- 직무와 관계없이 담고, 직무에 맞는 회사는 추천할 때 태그 표현 등장 횟수로 고른다",
    "- 구분: 공기업 이름 목록 → 공기업·공공기관, 그 밖은 사업보고서 '중소기업 등 해당 여부'(중소기업 해당 → 중소기업, 중견기업 해당 → 중견기업, 모두 미해당 → 대기업)",
    "- 규모: DART 단일회사 주요계정(매출액·영업이익·자산총계, 연결 우선)과 직원 현황(사업보고서 기준)",
    "- 위치: DART 기업개황 주소(본사 소재지)의 시·도, 시·군·구",
    "",
    "## 숫자",
    `- 공시검색: 유가증권(Y) ${listed("Y")}, 기타법인(E) ${listed("E")} → 직원 없는 투자상품 ${excludedNames.length}곳 제외 → 대상 ${rows.length}곳`,
    `- 제외한 투자상품(리츠·스팩·선박투자·인프라 투융자): ${excludedNames.join(", ") || "없음"}`,
    `- 원문 추출 성공 ${ok}곳 / ${rows.length}곳 (${rows.length ? Math.round((ok / rows.length) * 100) : 0}%)`,
    `- 후보 풀 ${entries.length}곳: ${COMPANY_TYPES.map((t) => `${t} ${count((e) => e.type === t)}`).join(", ")}`,
    `- 규모 정보 있음 ${count((e) => !!e.scale)}곳 (매출 ${count((e) => e.scale?.revenue !== undefined)}, 직원 수 ${count((e) => e.scale?.employees !== undefined)})`,
    `- 위치 확인 ${count((e) => !!e.region)}곳, 주소에서 지역을 찾지 못함 ${count((e) => !e.region)}곳`,
    `- 이름 목록 중 풀에 없는 공기업·공공기관: ${missingPublic.join(", ") || "없음"}`,
    "",
    "## 지역 분포 (본사 소재지)",
    ...[...SIDO_SHORT, ""].map((s) => [s || "확인 안 됨", count((e) => (e.region?.sido || "") === s)] as const).filter(([, n]) => n > 0).map(([s, n]) => `- ${s}: ${n}곳`),
    "",
    "## 업종 분포 (한국표준산업분류 중분류)",
    ...[...byIndustry].sort((a, b) => b[1] - a[1]).map(([k, n]) => `- ${k}: ${n}곳`),
    "",
    "## 후보 풀",
    "| 회사 | 구분 | 위치 | 업종 | 규모 | 보고서 | 문장 | 묶음 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...entries.map((e) => `| ${e.name} | ${e.type} | ${regionLabel(e.region) || `확인 안 됨: ${e.adres || "주소 없음"}`} | ${industryName(e.induty_code) || e.induty_code} | ${scaleLine(e.scale)} | ${e.report_nm} | ${e.sentences} | ${e.chunks} |`),
    "",
    "## 추출 실패",
    ...rows.filter(([, d]) => !d.ok).map(([, d]) => `- ${d.name}: ${d.note}`),
    "",
  ].join("\n");
  writeFileSync(join(DATA, "pool-report.md"), md);
  console.log(`\n후보 풀 ${entries.length}곳 저장 → data/pool.json, data/pool-text.json.gz, data/companies/, data/pool-report.md`);
}

main().catch((e) => {
  console.error("\n[중단]", e instanceof Error ? e.message : e);
  process.exit(1);
});
