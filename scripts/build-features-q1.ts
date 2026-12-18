/**
 * 1분기 모드 특징·라벨 (12/15). DART·Gemini를 부르지 않는다 (data/financials/, data/quarterly/11013/ 읽음).
 * 12/16: data/quarterly/11014/(3분기 보고서)가 있으면 직전 4분기 매출 증가율(q4_g)의 재료로만 읽는다. 없으면 q4_g는 빈 값.
 *   npm run build-features-q1
 * build-quarterly(1분기)가 끝날 때도 자동으로 부른다.
 * 결과: data/features-q1.json (ml/train_q1.py가 쓴다). 연간 모드 data/features.json은 그대로 둔다.
 * 12/18: 회사 카드용 표시 자료 data/card-q1.json도 함께 쓴다 (npm run build-card로 이것만 다시 만들 수 있다).
 * 예측 시점(t+1년 1분기 법정 기한) 이후 데이터가 특징에 들어가면 멈춘다 (assertNoLeak).
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ALL_FEATURES, assertNoLeak, Q1_FEATURES, Q1X_FEATURES } from "../lib/features";
import { buildRowsQ1, cardData, q1AsOf } from "../lib/features-q1";
import { FIRST_YEAR, withApiFiled, type CompanyFin } from "../lib/financials";
import { dayAfter, type QuarterFin } from "../lib/quarterly";

const ROOT = join(__dirname, "..");
const FIN = join(ROOT, "data", "financials");
const Q1 = join(ROOT, "data", "quarterly", "11013");
const Q3 = join(ROOT, "data", "quarterly", "11014");

const readDir = <T>(dir: string) =>
  readdirSync(dir)
    .filter((f) => /^dart-\d{8}\.json$/.test(f))
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf-8")) as T);

function load() {
  const { years } = JSON.parse(readFileSync(join(FIN, "index.json"), "utf-8")) as { years: number[] };
  const companies = readDir<CompanyFin>(FIN)
    .filter((c) => !c.excluded)
    .map(withApiFiled);
  const quarters = readDir<QuarterFin>(Q1);
  const hasQ3 = existsSync(join(Q3, "index.json"));
  const q3s = hasQ3 ? readDir<QuarterFin>(Q3) : [];
  return { years, companies, quarters, hasQ3, q3s, ts: years.filter((y) => y >= FIRST_YEAR + 1) };
}

/** 회사 카드용 표시 자료 (특징·모델과 무관, 화면 표시만) */
export function writeCard(d = load()) {
  const out = join(ROOT, "data", "card-q1.json");
  writeFileSync(out, JSON.stringify({ builtAt: new Date().toISOString(), years: d.ts, companies: cardData(d.companies, d.quarters, d.q3s, d.ts) }));
  console.log(`회사 카드 자료: data/card-q1.json (${d.companies.length}곳)`);
}

export function writeFeaturesQ1() {
  for (const p of [join(FIN, "index.json"), join(Q1, "index.json")])
    if (!existsSync(p)) {
      console.error(`[중단] ${p.slice(ROOT.length + 1)}이 없습니다. npm run build-financials, npm run build-quarterly를 먼저 실행하세요.`);
      process.exit(1);
    }
  const d = load();
  const { companies, quarters, hasQ3, q3s, ts } = d;
  if (!hasQ3) console.log("[알림] data/quarterly/11014/(3분기)가 없어 직전 4분기 매출 증가율(q4_g)은 빈 값입니다. npm run build-quarterly -- --reprt 11014 (키, 사용자 실행) 뒤 다시 만드세요.");
  const rows = buildRowsQ1(companies, quarters, ts, q3s);
  assertNoLeak(rows, q1AsOf);
  const out = join(ROOT, "data", "features-q1.json");
  writeFileSync(out, JSON.stringify({ builtAt: new Date().toISOString(), mode: "q1", years: ts, features: [...ALL_FEATURES, ...Q1_FEATURES], skipped: rows.skipped, rows: [...rows] }));

  console.log(`\n===== 1분기 모드 특징·라벨 (data/features-q1.json, ${rows.length}행) =====`);
  console.log("t     예측시점(기한 다음 날)  행   시점이후제출(제외)  라벨있음  라벨1비율  q1_g있음  q1_rel있음  자산증가율있음  부채비율있음");
  for (const t of ts) {
    const r = rows.filter((x) => x.year === t);
    const lab = r.filter((x) => x.label !== null);
    const has = (k: (typeof Q1_FEATURES)[number]) => String(r.filter((x) => x.features[k] !== null && x.features[k] !== undefined).length);
    console.log(
      `${t}  ${dayAfter(q1AsOf(t))}            ${String(r.length).padStart(4)}  ${String(rows.skipped?.[t]?.["예측 시점 이후 제출"] ?? 0).padStart(17)}  ${String(lab.length).padStart(7)}  ${lab.length ? ((lab.filter((x) => x.label === 1).length / lab.length) * 100).toFixed(1).padStart(7) + "%" : "      -"}  ${has("q1_g").padStart(7)}  ${has("q1_rel").padStart(9)}  ${has("asset_g").padStart(13)}  ${has("debt_ratio").padStart(11)}`,
    );
  }
  console.log("\n[12/16 추가 특징] 값이 있는 행 수 (괄호: 그해 행 대비)");
  console.log("t     " + Q1X_FEATURES.map((k) => k.padStart(15)).join(""));
  for (const t of ts) {
    const r = rows.filter((x) => x.year === t);
    console.log(`${t}  ` + Q1X_FEATURES.map((k) => {
      const n = r.filter((x) => x.features[k] !== null && x.features[k] !== undefined).length;
      return `${n} (${r.length ? Math.round((n / r.length) * 100) : 0}%)`.padStart(15);
    }).join(""));
  }
  console.log("공시일 이후 데이터 검사(assertNoLeak, 1분기 기한 기준, 추가 특징은 특징마다): 통과");
  writeCard(d);
  return rows;
}

if (require.main === module) {
  if (process.argv.includes("--card")) writeCard();
  else writeFeaturesQ1();
}
