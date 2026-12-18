/**
 * 특징·라벨 만들기 (12/15 Must 2·3). DART·Gemini를 부르지 않는다 (data/financials/만 읽음).
 *   npm run build-features
 * build-financials가 끝날 때도 자동으로 부른다.
 * 결과: data/features.json (학습 ml/train_tree.py와 앱이 같이 쓴다)
 * 공시일 이후 데이터가 특징에 들어가면 멈춘다 (assertNoLeak).
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cutoffOf, FIRST_YEAR, withApiFiled, type CompanyFin } from "../lib/financials";
import { ALL_FEATURES, assertNoLeak, buildRows } from "../lib/features";

const ROOT = join(__dirname, "..");
const DIR = join(ROOT, "data", "financials");

export function writeFeatures(original: CompanyFin[], years: number[], out = join(ROOT, "data", "features.json")) {
  // 공시검색에서 최초 제출본을 못 찾은 해: 주요계정 접수일이 예측 시점 이전이면 그 날을 공시일로 (lib/financials.ts withApiFiled)
  const companies = original.map(withApiFiled);
  // 특징은 t-1년 값이 있어야 하므로 FIRST_YEAR+1부터. 마지막 해(라벨 없음)는 앱 예측용으로 남긴다.
  const ts = years.filter((y) => y >= FIRST_YEAR + 1);
  const rows = buildRows(companies, ts);
  assertNoLeak(rows);
  writeFileSync(out, JSON.stringify({ builtAt: new Date().toISOString(), years: ts, features: ALL_FEATURES, skipped: rows.skipped, rows: [...rows] }));

  const fromApi = (t: number) => {
    const ids = new Set(rows.filter((x) => x.year === t).map((x) => x.companyId));
    return companies.filter((c) => c.years[String(t)]?.filedFrom === "주요계정" && ids.has(c.companyId)).length;
  };
  console.log(`\n===== 특징·라벨 (${out.slice(ROOT.length + 1).replace(/\\/g, "/")}, ${rows.length}행) =====`);
  console.log("t     예측시점    행   시점이후제출(제외)  공시일없음(제외)  주요계정접수일로살린행  라벨있음  라벨1   라벨1비율  g1없음  g3없음  업종중앙값(전체로 대체)");
  for (const t of ts) {
    const r = rows.filter((x) => x.year === t);
    const lab = r.filter((x) => x.label !== null);
    const one = lab.filter((x) => x.label === 1).length;
    const sk = rows.skipped?.[t];
    console.log(
      `${t}  ${cutoffOf(t)}  ${String(r.length).padStart(4)}  ${String(sk?.["예측 시점 이후 제출"] ?? 0).padStart(17)}  ${String(sk?.["공시일 없음"] ?? 0).padStart(15)}  ${String(fromApi(t)).padStart(21)}  ${String(lab.length).padStart(7)}  ${String(one).padStart(5)}  ${lab.length ? ((one / lab.length) * 100).toFixed(1).padStart(7) + "%" : "      -"}  ${String(r.filter((x) => x.features.g1 === null).length).padStart(6)}  ${String(r.filter((x) => x.features.g3 === null).length).padStart(6)}  ${String(r.filter((x) => x.median.scope === "전체").length).padStart(6)}`,
    );
  }
  const late = Object.values(rows.skipped || {}).reduce((n, s) => n + s["예측 시점 이후 제출"], 0);
  const nofile = Object.values(rows.skipped || {}).reduce((n, s) => n + s["공시일 없음"], 0);
  const revived = ts.reduce((n, t) => n + fromApi(t), 0);
  console.log(`제외 합계: 예측 시점 이후 제출 ${late}건, 공시일 없음 ${nofile}건 (회사·연도 단위)`);
  console.log(`주요계정 접수일로 공시일을 채워 살린 행: ${revived}건`);
  const lab = rows.filter((x) => x.label !== null);
  console.log(`라벨 1 비율 (전체): ${lab.length ? ((lab.filter((x) => x.label === 1).length / lab.length) * 100).toFixed(1) : "-"}% (${lab.length}행)`);
  console.log("공시일 이후 데이터 검사(assertNoLeak): 통과");
  return rows;
}

function main() {
  const idx = join(DIR, "index.json");
  if (!existsSync(idx)) {
    console.error("[중단] data/financials/index.json이 없습니다. 먼저 npm run build-financials를 실행하세요.");
    process.exit(1);
  }
  const { years } = JSON.parse(readFileSync(idx, "utf-8")) as { years: number[] };
  const companies = readdirSync(DIR)
    .filter((f) => /^dart-\d{8}\.json$/.test(f))
    .map((f) => JSON.parse(readFileSync(join(DIR, f), "utf-8")) as CompanyFin)
    .filter((c) => !c.excluded);
  writeFeatures(companies, years);
}

if (require.main === module) main();
