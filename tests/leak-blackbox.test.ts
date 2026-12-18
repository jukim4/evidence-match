// 블랙박스 누수 검사 (12/18 외부 검토에서 옮김). 저장된 실제 데이터(data/financials, data/quarterly)로,
// 예측 시점(1분기 기한) 뒤에 제출된 연간·1분기·3분기 숫자를 모두 무작위 값으로 바꿔도 특징이 그대로인지 본다.
// 검사력 확인: 시점을 1년 앞당겨 흔들면(그때 이미 보이던 숫자까지 바뀜) 특징이 많이 바뀌어야 한다.
// 특징 코드가 스스로 적는 출처 날짜(assertNoLeak)와 달리, 창을 거치지 않고 읽는 코드가 생겨도 잡는다. 네트워크·키 없음.
// 데이터 폴더가 없으면 건너뛴다.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildRowsQ1, q1AsOf } from "@/lib/features-q1";
import { withApiFiled, type CompanyFin } from "@/lib/financials";
import type { FeatureRow } from "@/lib/features";
import { withApiFiledQ, type QAcc, type QuarterFin } from "@/lib/quarterly";

const ROOT = join(__dirname, "..");
const DIRS = { fin: join(ROOT, "data", "financials"), q1: join(ROOT, "data", "quarterly", "11013"), q3: join(ROOT, "data", "quarterly", "11014") };
const ready = Object.values(DIRS).every((d) => existsSync(join(d, "index.json")));
const readDir = <T>(dir: string) =>
  readdirSync(dir)
    .filter((f) => /^dart-\d{8}\.json$/.test(f))
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf-8")) as T);

function scrambler(seed0 = 1) {
  let seed = seed0;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const scr = (v: number | null) => (typeof v === "number" ? Math.round((rnd() * 4 - 1) * 1e11) : v);
  const fin = (cs: CompanyFin[], asOf: string): CompanyFin[] =>
    cs.map((c) => ({
      ...c,
      years: Object.fromEntries(
        Object.entries(c.years).map(([y, v]) => [y, v.filed && v.filed > asOf ? { ...v, revenue: scr(v.revenue), operatingIncome: scr(v.operatingIncome), netIncome: scr(v.netIncome) } : v]),
      ),
    }));
  const acc = (a: QAcc | undefined): QAcc | undefined => a && (Object.fromEntries(Object.entries(a).map(([k, v]) => [k, scr(v as number | null)])) as QAcc);
  const quarter = (qs: QuarterFin[], asOf: string): QuarterFin[] =>
    qs.map((q) => ({
      ...q,
      periods: Object.fromEntries(Object.entries(q.periods).map(([y, v]) => [y, v.filed && v.filed > asOf ? { ...v, CFS: acc(v.CFS), OFS: acc(v.OFS) } : v])),
    }));
  return { fin, quarter };
}

/** 두 결과에서 특징이 하나라도 다른 행 수 (행이 없어져도 다름으로 센다) */
function diffRows(a: FeatureRow[], b: FeatureRow[]) {
  const mb = new Map(b.map((r) => [r.companyId, r]));
  return a.filter((r) => {
    const s = mb.get(r.companyId);
    return !s || JSON.stringify(r.features) !== JSON.stringify(s.features);
  }).length;
}

describe.skipIf(!ready)("블랙박스 누수 검사 (실제 데이터)", () => {
  const load = () => ({
    companies: readDir<CompanyFin>(DIRS.fin)
      .filter((c) => !c.excluded)
      .map(withApiFiled),
    q1: readDir<QuarterFin>(DIRS.q1).map(withApiFiledQ),
    q3: readDir<QuarterFin>(DIRS.q3).map(withApiFiledQ),
  });
  const d = ready ? load() : { companies: [], q1: [], q3: [] };

  it.each([2017, 2020, 2022, 2025])("t=%i: 예측 시점 뒤에 제출된 숫자를 모두 무작위로 바꿔도 특징이 같다", (t) => {
    const asOf = q1AsOf(t);
    const s = scrambler(t);
    const a = buildRowsQ1(d.companies, d.q1, [t], d.q3);
    const b = buildRowsQ1(s.fin(d.companies, asOf), s.quarter(d.q1, asOf), [t], s.quarter(d.q3, asOf));
    expect(a.length).toBeGreaterThan(500);
    expect(diffRows(a, b)).toBe(0);
  });

  it("검사력: 시점을 1년 앞당겨 흔들면 대부분의 행 특징이 바뀐다", () => {
    const t = 2020;
    const s = scrambler(t);
    const early = q1AsOf(t - 1);
    const a = buildRowsQ1(d.companies, d.q1, [t], d.q3);
    const b = buildRowsQ1(s.fin(d.companies, early), s.quarter(d.q1, early), [t], s.quarter(d.q3, early));
    expect(diffRows(a, b)).toBeGreaterThan(a.length * 0.9);
  });
}, 120_000);
