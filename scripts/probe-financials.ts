/**
 * 0단계 가능성 테스트 (12/15 주제 전환). 사용자가 직접 실행한다: .env.local의 DART_API_KEY를 쓴다. Gemini는 부르지 않는다.
 *   npm run probe:financials
 *
 * 후보 풀 727곳 중 20곳(회사 id 순으로 고르게 뽑음)에 대해:
 * 1. 단일회사 주요계정(fnlttSinglAcnt, 사업보고서 11011)을 2013~2025 사업연도로 부른다 (20곳 × 13년 = 260번).
 *    → 몇 년도부터 매출액·영업이익·당기순이익이 받아지는지, 연결/별도 비율, 계정 이름이 다른 경우, 공시일(접수번호 앞 8자리)
 * 2. 다중회사 주요계정(fnlttMultiAcnt)을 2015·2024년에 20곳을 한 번에 부른다 (2번).
 *    → 단일회사와 숫자가 같으면 전체 수집을 회사×연도(약 9천 번) 대신 연도×100곳(약 100번)으로 할 수 있다.
 * 결과: tests/results/step0-financials.md (요약), tests/results/step0-financials-raw.json (원본 응답)
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DartError, getJson } from "../lib/dart";
import type { PoolEntry } from "../lib/pool";
import { loadEnv } from "./env";
import { SLEEP_MS } from "./pool-config";

const ROOT = join(__dirname, "..");
const YEARS = Array.from({ length: 13 }, (_, i) => 2013 + i);
const SAMPLE = 20;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Row = {
  rcept_no?: string;
  corp_code?: string;
  bsns_year?: string;
  fs_div?: string;
  sj_div?: string;
  account_nm: string;
  thstrm_dt?: string;
  thstrm_amount?: string;
};

// 지금 생각하는 계정 이름 규칙 (공백을 뺀 뒤 비교). 0단계 결과를 보고 고친다.
export const ACCOUNT = {
  revenue: /^(매출액|수익\(매출액\)|영업수익|매출|수익)$/,
  operatingIncome: /^(영업이익|영업이익\(손실\)|영업손실|영업손익)$/,
  netIncome: /^((연결)?당기순이익|(연결)?당기순이익\(손실\)|당기순손실|당기순손익)$/,
};
const KEYS = Object.keys(ACCOUNT) as (keyof typeof ACCOUNT)[];
const LABEL = { revenue: "매출액", operatingIncome: "영업이익", netIncome: "당기순이익" };
const clean = (s: string) => s.replace(/\s/g, "");
const num = (s?: string) => {
  const t = (s || "").replace(/[,\s]/g, "");
  return /^-?\d+$/.test(t) ? Number(t) : undefined;
};

async function call(path: string, q: Record<string, string>): Promise<{ status: string; list: Row[] }> {
  await sleep(SLEEP_MS);
  try {
    const r = await getJson<{ list?: Row[] }>(path, q);
    return { status: "000", list: r.list || [] };
  } catch (e) {
    if (e instanceof DartError && ["013"].includes(e.code)) return { status: e.code, list: [] };
    throw e;
  }
}

/** 연결 우선, 없으면 별도. 계정마다 금액과 실제 계정 이름 */
function pickFs(rows: Row[]) {
  const fs = rows.some((r) => r.fs_div === "CFS") ? "CFS" : rows.some((r) => r.fs_div === "OFS") ? "OFS" : "";
  const mine = rows.filter((r) => r.fs_div === fs);
  const out: Record<string, { name: string; amount?: number } | undefined> = {};
  for (const k of KEYS) {
    const r = mine.find((x) => ACCOUNT[k].test(clean(x.account_nm)));
    out[k] = r ? { name: r.account_nm, amount: num(r.thstrm_amount) } : undefined;
  }
  return { fs, out, names: [...new Set(mine.map((r) => r.account_nm))], rcept_no: mine[0]?.rcept_no || "", thstrm_dt: mine[0]?.thstrm_dt || "" };
}

async function main() {
  loadEnv(ROOT);
  if (!process.env.DART_API_KEY) {
    console.error("[중단] .env.local에 DART_API_KEY를 넣어 주세요.");
    process.exit(1);
  }
  const pool = (JSON.parse(readFileSync(join(ROOT, "data", "pool.json"), "utf-8")).companies as PoolEntry[]).sort((a, b) =>
    a.companyId.localeCompare(b.companyId),
  );
  const sample = Array.from({ length: SAMPLE }, (_, i) => pool[Math.floor((i * pool.length) / SAMPLE)]);
  const corp = (e: PoolEntry) => e.companyId.replace(/^dart-/, "");
  console.log(`표본 ${sample.length}곳: ${sample.map((e) => e.name).join(", ")}`);

  // ── 1. 단일회사 주요계정 ──
  type Cell = { status: string; fs: string; got: Record<string, boolean>; names: string[]; unmatched: string[]; rcept_no: string; thstrm_dt: string; amounts: Record<string, number | undefined> };
  const raw: Record<string, Record<number, Row[]>> = {};
  const grid: Record<string, Record<number, Cell>> = {};
  let calls = 0;
  for (const [i, e] of sample.entries()) {
    raw[e.companyId] = {};
    grid[e.companyId] = {};
    for (const y of YEARS) {
      const r = await call("fnlttSinglAcnt.json", { corp_code: corp(e), bsns_year: String(y), reprt_code: "11011" });
      calls++;
      raw[e.companyId][y] = r.list;
      const p = pickFs(r.list);
      grid[e.companyId][y] = {
        status: r.status,
        fs: p.fs,
        got: Object.fromEntries(KEYS.map((k) => [k, p.out[k]?.amount !== undefined])),
        names: p.names,
        unmatched: KEYS.filter((k) => !p.out[k]).map((k) => LABEL[k]),
        rcept_no: p.rcept_no,
        thstrm_dt: p.thstrm_dt,
        amounts: Object.fromEntries(KEYS.map((k) => [k, p.out[k]?.amount])),
      };
    }
    console.log(`[${i + 1}/${sample.length}] ${e.name} 완료`);
  }

  // ── 2. 다중회사 주요계정: 같은 숫자인지 ──
  const multi: { year: number; status: string; companies: number; same: number; diff: string[]; missing: string[] }[] = [];
  for (const y of [2015, 2024]) {
    const r = await call("fnlttMultiAcnt.json", { corp_code: sample.map(corp).join(","), bsns_year: String(y), reprt_code: "11011" });
    calls++;
    const by = new Map<string, Row[]>();
    for (const row of r.list) by.set(row.corp_code || "", [...(by.get(row.corp_code || "") || []), row]);
    let same = 0;
    const diff: string[] = [];
    const missing: string[] = [];
    for (const e of sample) {
      const single = grid[e.companyId][y];
      const rows = by.get(corp(e));
      if (!rows) {
        if (single.fs) missing.push(e.name);
        continue;
      }
      const m = pickFs(rows);
      const ok = KEYS.every((k) => m.out[k]?.amount === single.amounts[k]) && m.fs === single.fs;
      if (ok) same++;
      else diff.push(`${e.name}(${KEYS.map((k) => `${LABEL[k]} ${single.amounts[k] ?? "-"}→${m.out[k]?.amount ?? "-"}`).join(", ")}, ${single.fs}→${m.fs})`);
    }
    multi.push({ year: y, status: r.status, companies: by.size, same, diff, missing });
  }

  // ── 요약 ──
  const L: string[] = [];
  L.push("# 0단계 가능성 테스트: DART 재무정보 (주요계정)", "");
  L.push(`실행 ${new Date().toISOString()} · 표본 ${sample.length}곳 · 사업연도 ${YEARS[0]}~${YEARS.at(-1)} · DART 호출 ${calls}번`, "");
  L.push("## 연도별로 값을 받은 회사 수 (20곳 중)", "", "| 사업연도 | 응답 있음 | 매출액 | 영업이익 | 당기순이익 | 연결 | 별도 |", "|---|---|---|---|---|---|---|");
  for (const y of YEARS) {
    const cs = sample.map((e) => grid[e.companyId][y]);
    const n = (f: (c: Cell) => boolean) => cs.filter(f).length;
    L.push(`| ${y} | ${n((c) => !!c.fs)} | ${n((c) => c.got.revenue)} | ${n((c) => c.got.operatingIncome)} | ${n((c) => c.got.netIncome)} | ${n((c) => c.fs === "CFS")} | ${n((c) => c.fs === "OFS")} |`);
  }
  L.push("", "## 회사별 처음 받은 연도", "", "| 회사 | 업종 | 처음 응답 | 세 계정 모두 처음 | 연결/별도(받은 해 수) | 못 맞춘 계정 |", "|---|---|---|---|---|---|");
  for (const e of sample) {
    const g = grid[e.companyId];
    const first = YEARS.find((y) => g[y].fs);
    const firstAll = YEARS.find((y) => KEYS.every((k) => g[y].got[k]));
    const cfs = YEARS.filter((y) => g[y].fs === "CFS").length;
    const ofs = YEARS.filter((y) => g[y].fs === "OFS").length;
    const un = [...new Set(YEARS.flatMap((y) => (g[y].fs ? g[y].unmatched.map((u) => `${u}(${y})`) : [])))];
    L.push(`| ${e.name} | ${e.induty_code} | ${first ?? "없음"} | ${firstAll ?? "없음"} | ${cfs}/${ofs} | ${un.slice(0, 4).join(", ")}${un.length > 4 ? ` 외 ${un.length - 4}` : ""} |`);
  }
  // 계정 이름: 규칙에 맞은 이름과, 응답에 있었지만 세 계정 규칙에 안 맞은 손익 계정 이름
  const matched: Record<string, Map<string, number>> = { revenue: new Map(), operatingIncome: new Map(), netIncome: new Map() };
  const other = new Map<string, number>();
  for (const e of sample)
    for (const y of YEARS) {
      const rows = raw[e.companyId][y];
      const fs = grid[e.companyId][y].fs;
      for (const r of rows.filter((x) => x.fs_div === fs)) {
        const k = KEYS.find((kk) => ACCOUNT[kk].test(clean(r.account_nm)));
        if (k) matched[k].set(r.account_nm, (matched[k].get(r.account_nm) || 0) + 1);
        else if (r.sj_div === "IS" || r.sj_div === "CIS") other.set(r.account_nm, (other.get(r.account_nm) || 0) + 1);
      }
    }
  const fmt = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}(${v})`).join(", ") || "없음";
  L.push("", "## 계정 이름", "");
  for (const k of KEYS) L.push(`- ${LABEL[k]}로 맞춘 이름: ${fmt(matched[k])}`);
  L.push(`- 손익계산서 행 중 위 규칙에 안 맞은 이름: ${fmt(other)}`);
  // 공시일
  const dates = sample.flatMap((e) => YEARS.filter((y) => grid[e.companyId][y].rcept_no).map((y) => ({ y, d: grid[e.companyId][y].rcept_no.slice(0, 8) })));
  const late = dates.filter(({ y, d }) => d > `${y + 1}0531`);
  L.push("", "## 공시일 (접수번호 앞 8자리)", "");
  L.push(`- 접수번호가 있는 회사·연도 ${dates.length}건 중 다음 해 5/31 이후 접수 ${late.length}건 (정정 공시로 접수번호가 바뀐 경우일 수 있음)`);
  if (late.length) L.push(`- 예: ${late.slice(0, 8).map((x) => `${x.y}→${x.d}`).join(", ")}`);
  const nonDec = sample.flatMap((e) => YEARS.filter((y) => grid[e.companyId][y].thstrm_dt && !/12\.31/.test(grid[e.companyId][y].thstrm_dt)).map((y) => `${e.name} ${y}: ${grid[e.companyId][y].thstrm_dt}`));
  L.push(`- 12월 결산이 아닌 경우: ${nonDec.slice(0, 5).join(" / ") || "없음"}`);
  L.push("", "## 다중회사 주요계정 (fnlttMultiAcnt)과 단일회사 비교", "");
  for (const m of multi)
    L.push(
      `- ${m.year}: 응답 ${m.status}, 회사 ${m.companies}곳, 같은 숫자 ${m.same}곳${m.diff.length ? `, 다름 ${m.diff.length}곳: ${m.diff.join(" / ")}` : ""}${m.missing.length ? `, 다중에서 빠짐: ${m.missing.join(", ")}` : ""}`,
    );

  const dir = join(ROOT, "tests", "results");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "step0-financials.md"), L.join("\n") + "\n");
  writeFileSync(join(dir, "step0-financials-raw.json"), JSON.stringify({ sample: sample.map((e) => e.companyId), raw, grid, multi }, null, 1));
  console.log("\n" + L.join("\n"));
  console.log(`\n저장: tests/results/step0-financials.md`);
}

main().catch((e) => {
  console.error("\n[중단]", e instanceof Error ? e.message : e);
  process.exit(1);
});
