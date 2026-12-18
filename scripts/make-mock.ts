/**
 * 화면 확인용 가짜 데이터 (12/15). 실제 회사·숫자가 아니다. DART·Gemini를 부르지 않는다.
 *   npm run mock   (이 스크립트 → python ml/train_tree.py --mock)
 * 결과: data/mock/financials.json (CompanyFin 배열), data/mock/features.json (build-features와 같은 형식),
 *       그다음 학습 스크립트가 data/mock/tree.json, data/mock/model-eval.json을 만든다.
 * 실제 data/features.json이 생기면 화면은 자동으로 실제 데이터를 쓴다 (lib/growth.ts).
 * 화면 예외를 보이려고 일부러 넣은 회사:
 *   가상신생 (재무 1년뿐 → 예측 안 함), 가상금융 (매출액 계정 없음 → 제외),
 *   가상지각 (매년 5월 제출 → 4월 1일 기준 보고서 없음), 가상전자 B (2025년 보고서만 4월 10일 제출 → 2024년 기준 예측)
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { exclusion, NO_REVENUE, type CompanyFin } from "../lib/financials";
import { writeFeatures } from "./build-features";

const ROOT = join(__dirname, "..");
const OUT = join(ROOT, "data", "mock");
const YEARS = Array.from({ length: 11 }, (_, i) => 2015 + i);

// 같은 결과가 나오도록 고정 씨앗 난수
let seed = 20261215;
const rand = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const normal = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
const pad = (n: number) => String(n).padStart(2, "0");

const INDUSTRIES: [string, string, number, number][] = [
  ["26110", "전자", 18, 0.06],
  ["20111", "화학", 15, 0.03],
  ["10711", "식품", 14, 0.02],
  ["30121", "자동차부품", 12, 0.04],
  ["46102", "상사", 10, 0.01],
  ["21210", "제약", 8, 0.08],
  ["58221", "소프트웨어", 3, 0.1], // 5곳 미만 → 전체 중앙값
];
const yearShock = Object.fromEntries(YEARS.map((y) => [y, normal() * 0.05]));

let serial = 0;
function company(name: string, code: string, mu: number, opts: { filedMonth?: (y: number) => [number, number]; from?: number } = {}): CompanyFin {
  serial++;
  const ce = normal() * 0.03;
  let rev = Math.exp(Math.log(5e11) + normal());
  let g = mu + ce;
  let m = 0.06 + normal() * 0.05;
  const years: CompanyFin["years"] = {};
  for (const y of YEARS) {
    const mPrev = m;
    g = mu + ce + 0.45 * (g - mu - ce) + 0.5 * (mPrev - 0.06) + normal() * 0.12 + yearShock[y];
    if (y > YEARS[0]) rev = Math.max(1e9, rev * (1 + g));
    m = Math.max(-0.3, Math.min(0.35, m + normal() * 0.015));
    if (opts.from && y < opts.from) continue;
    const oi = rev * m;
    const [mon, day] = opts.filedMonth ? opts.filedMonth(y) : [3, 10 + Math.floor(rand() * 22)];
    const filed = `${y + 1}${pad(mon)}${pad(day)}`;
    years[String(y)] = {
      fs: rand() < 0.93 ? "연결" : "별도",
      revenue: Math.round(rev / 1e6) * 1e6,
      operatingIncome: rand() < 0.03 ? null : Math.round(oi / 1e6) * 1e6, // 가끔 빈 값 (결측 그대로 학습)
      netIncome: Math.round((oi * 0.75 + rev * normal() * 0.02) / 1e6) * 1e6,
      rcept_no_api: `${filed}${String(800000 + serial).padStart(6, "0")}`,
      filed,
      report_nm: `사업보고서 (${y}.12)`,
      rcept_no: `${filed}${String(serial).padStart(6, "0")}`,
    };
  }
  return { companyId: `mock-${String(serial).padStart(3, "0")}`, name, induty_code: code, years };
}

const companies: CompanyFin[] = [];
for (const [code, word, n, mu] of INDUSTRIES)
  for (let i = 0; i < n; i++) {
    const name = `가상${word} ${String.fromCharCode(65 + i)}`;
    companies.push(
      name === "가상전자 B" ? company(name, code, mu, { filedMonth: (y) => (y === 2025 ? [4, 10] : [3, 20]) }) : company(name, code, mu),
    );
  }
companies.push(company("가상신생", "26110", 0.06, { from: 2025 }));
companies.push(company("가상지각", "20111", 0.03, { filedMonth: () => [5, 15] }));
const fin = company("가상금융", "64121", 0.03);
for (const y of Object.values(fin.years)) y.revenue = null;
companies.push(fin);
for (const c of companies) {
  const ex = exclusion(c);
  if (ex) c.excluded = ex;
}

mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, "financials.json"), JSON.stringify(companies));
console.log(`가짜 회사 ${companies.length}곳 (제외 ${companies.filter((c) => c.excluded === NO_REVENUE).length}곳) → data/mock/financials.json`);
writeFeatures(
  companies.filter((c) => !c.excluded),
  YEARS,
  join(OUT, "features.json"),
);
