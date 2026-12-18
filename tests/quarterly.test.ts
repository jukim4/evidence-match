// 분기 보고서 규칙(lib/quarterly.ts)과 1분기 모드 특징(lib/features-q1.ts). 네트워크 없음.
import { describe, expect, it } from "vitest";
import { assertNoLeak, featuresAt } from "@/lib/features";
import { buildRowsQ1, q1AsOf } from "@/lib/features-q1";
import type { CompanyFin } from "@/lib/financials";
import { dayAfter, originalQuarterFilings, pickQuarter, quarterDeadline, withApiFiledQ, type QAcc, type QuarterFin } from "@/lib/quarterly";

describe("분기 법정 기한: 분기 종료 후 45일, 토·일·공휴일이면 다음 영업일", () => {
  it("1분기", () => {
    expect(quarterDeadline(2025, "11013")).toBe("20250515"); // 목
    expect(quarterDeadline(2024, "11013")).toBe("20240516"); // 5/15 부처님오신날
    expect(quarterDeadline(2021, "11013")).toBe("20210517"); // 5/15 토
    expect(quarterDeadline(2026, "11013")).toBe("20260515"); // 금
  });
  it("반기·3분기", () => {
    expect(quarterDeadline(2025, "11012")).toBe("20250814");
    expect(quarterDeadline(2021, "11012")).toBe("20210817"); // 8/14 토 → 8/16 대체공휴일 → 8/17
    expect(quarterDeadline(2025, "11014")).toBe("20251114");
  });
  it("예측 시점 = 기한 다음 날, 특징 창은 기한 당일까지 포함", () => {
    expect(q1AsOf(2023)).toBe("20240516");
    expect(dayAfter("20240516")).toBe("20240517");
    expect(dayAfter("20241231")).toBe("20250101");
  });
});

describe("분기 수집 규칙", () => {
  it("연결·별도를 둘 다 저장하고 손익·재무상태표 행을 읽는다 (순이익 이름 변형 포함)", () => {
    const rows = [
      { fs_div: "CFS", sj_div: "IS", account_nm: "매출액", thstrm_amount: "1,000", thstrm_add_amount: "1,000", rcept_no: "20250515000001" },
      { fs_div: "CFS", sj_div: "IS", account_nm: "영업이익", thstrm_amount: "100" },
      { fs_div: "CFS", sj_div: "IS", account_nm: "분기순이익(손실)", thstrm_amount: "-5" },
      { fs_div: "CFS", sj_div: "BS", account_nm: "자산총계", thstrm_amount: "5000" },
      { fs_div: "CFS", sj_div: "BS", account_nm: "부채총계", thstrm_amount: "2000" },
      { fs_div: "CFS", sj_div: "BS", account_nm: "자본총계", thstrm_amount: "3000" },
      { fs_div: "OFS", sj_div: "IS", account_nm: "매출액", thstrm_amount: "800" },
    ];
    const q = pickQuarter(rows)!;
    expect(q.CFS).toEqual({ revenue: 1000, revenue_add: 1000, operatingIncome: 100, operatingIncome_add: null, netIncome: -5, assets: 5000, liabilities: 2000, equity: 3000 });
    expect(q.OFS?.revenue).toBe(800);
    expect(q.rcept_no_api).toBe("20250515000001");
  });
  it("기간별 최초 제출본: 1분기는 (YYYY.03)만, 정정본·3분기 보고서는 뺀다", () => {
    const f = originalQuarterFilings(
      [
        { report_nm: "[기재정정]분기보고서 (2024.03)", rcept_no: "20240801000001", rcept_dt: "20240801" },
        { report_nm: "분기보고서 (2024.03)", rcept_no: "20240514000002", rcept_dt: "20240514" },
        { report_nm: "분기보고서 (2024.09)", rcept_no: "20241114000003", rcept_dt: "20241114" },
      ],
      "11013",
    );
    expect(Object.keys(f)).toEqual(["2024"]);
    expect(f[2024].rcept_dt).toBe("20240514");
  });
});

// ───── 1분기 모드 특징 ─────
const acc = (revenue: number, extra: Partial<QAcc> = {}): QAcc => ({ revenue, revenue_add: revenue, operatingIncome: revenue / 10, operatingIncome_add: null, netIncome: 1, assets: 1000, liabilities: 500, equity: 500, ...extra });
const fin = (id: string, ind: string, filed: Record<number, string>): CompanyFin => ({
  companyId: id,
  name: id,
  induty_code: ind,
  years: Object.fromEntries(
    [2021, 2022, 2023].map((y, i) => [y, { fs: "연결" as const, revenue: 100 + i * 10, operatingIncome: 10, netIncome: 1, rcept_no_api: "", filed: filed[y] ?? `${y + 1}0320`, report_nm: null, rcept_no: null }]),
  ),
});
const qf = (id: string, ind: string, p: Record<number, { cfs?: QAcc; ofs?: QAcc; filed: string | null; api?: string }>): QuarterFin => ({
  companyId: id,
  name: id,
  induty_code: ind,
  reprt: "11013",
  periods: Object.fromEntries(Object.entries(p).map(([y, v]) => [y, { CFS: v.cfs, OFS: v.ofs, rcept_no_api: v.api || "", filed: v.filed, report_nm: null, rcept_no: null }])),
});

describe("1분기 모드 특징", () => {
  const cs = [fin("A", "26", {}), fin("B", "26", {})];
  it("1분기 매출 증가율·영업이익률·자산 증가율·부채비율, 업종 5곳 미만이면 전체 중앙값", () => {
    const qs = [
      qf("A", "26", { 2023: { cfs: acc(100, { assets: 1000 }), filed: "20230512" }, 2024: { cfs: acc(130, { assets: 1100, liabilities: 600, equity: 400 }), filed: "20240514" } }),
      qf("B", "26", { 2023: { cfs: acc(100), filed: "20230512" }, 2024: { cfs: acc(110), filed: "20240514" } }),
    ];
    const rows = buildRowsQ1(cs, qs, [2023]);
    const a = rows.find((r) => r.companyId === "A")!;
    expect(a.asOf).toBe("20240516");
    expect(a.features.q1_g).toBeCloseTo(0.3, 6);
    expect(a.features.q1_rel).toBeCloseTo(0.3 - 0.2, 6); // 중앙값 (0.3+0.1)/2
    expect(a.features.q1_margin).toBeCloseTo(0.1, 6);
    expect(a.features.asset_g).toBeCloseTo(0.1, 6);
    expect(a.features.debt_ratio).toBeCloseTo(1.5, 6);
    expect(() => assertNoLeak(rows, q1AsOf)).not.toThrow();
  });
  it("두 해 기준이 다르면(연결 ↔ 별도) 증가율을 만들지 않는다", () => {
    const qs = [qf("A", "26", { 2023: { ofs: acc(100), filed: "20230512" }, 2024: { cfs: acc(130), filed: "20240514" } })];
    const a = buildRowsQ1(cs, qs, [2023]).find((r) => r.companyId === "A")!;
    expect(a.features.q1_g).toBeNull();
    expect(a.features.asset_g).toBeNull();
    expect(a.features.q1_margin).toBeCloseTo(0.1, 6); // 한 해 값은 그대로
  });
  it("회귀: 1분기 기한 뒤에 낸 1분기 보고서는 쓰지 않는다 (값을 바꿔도 특징 그대로)", () => {
    const late = (rev: number) => [qf("A", "26", { 2023: { cfs: acc(100), filed: "20230512" }, 2024: { cfs: acc(rev), filed: "20240520" } })];
    const r1 = buildRowsQ1(cs, late(130), [2023]).find((r) => r.companyId === "A")!;
    const r2 = buildRowsQ1(cs, late(999), [2023]).find((r) => r.companyId === "A")!;
    expect(r1.features.q1_g).toBeNull();
    expect(r1.features).toEqual(r2.features);
    expect(r1.sourceMax <= r1.asOf).toBe(true);
  });
  it("사업보고서를 4월 이후·1분기 기한 전에 냈으면 1분기 모드에서는 들어온다", () => {
    const c = fin("L", "26", { 2023: "20240510" });
    expect(featuresAt(c, 2023, [c])).toBeNull(); // 연간 모드: 4월 1일 기준이라 빠짐
    expect(featuresAt(c, 2023, [c], q1AsOf)).not.toBeNull();
  });
  it("최초본을 못 찾은 분기: 주요계정 접수일이 기한 이전이면 쓰고, 이후면 비운다", () => {
    const q = qf("A", "26", { 2024: { cfs: acc(1), filed: null, api: "20240514000001" }, 2023: { cfs: acc(1), filed: null, api: "20230815000001" } });
    const w = withApiFiledQ(q);
    expect(w.periods["2024"]).toMatchObject({ filed: "20240514", filedFrom: "주요계정" });
    expect(w.periods["2023"].filed).toBeNull();
  });
  it("assertNoLeak은 1분기 규칙으로 검사한다 (연간 규칙 시점이면 실패)", () => {
    const rows = buildRowsQ1(cs, [], [2023]);
    expect(() => assertNoLeak(rows, q1AsOf)).not.toThrow();
    expect(() => assertNoLeak(rows)).toThrow(/공시일 이후 데이터/);
  });
});

// ───── 12/16 추가 특징 (1분기 시점 그대로, 정보만 늘림) ─────
describe("1분기 모드 추가 특징 (12/16)", () => {
  const cs = [fin("A", "26", {}), fin("B", "26", {})]; // 연간(연결) 2021 100 · 2022 110 · 2023 120, 다음 해 3/20 제출
  const q3 = (id: string, cum: Record<number, { v: number; filed: string; ofs?: boolean }>): QuarterFin => ({
    ...qf(id, "26", Object.fromEntries(Object.entries(cum).map(([y, x]) => [y, { [x.ofs ? "ofs" : "cfs"]: acc(0, { revenue: x.v / 3, revenue_add: x.v }), filed: x.filed }]))),
    reprt: "11014",
  });
  const q1s = (b2024: number, filed2024 = "20240514") => [
    qf("A", "26", { 2021: { cfs: acc(25), filed: "20210512" }, 2022: { cfs: acc(22), filed: "20220512" }, 2023: { cfs: acc(30), filed: "20230512" }, 2024: { cfs: acc(35), filed: filed2024 } }),
    qf("B", "26", { 2021: { cfs: acc(25), filed: "20210512" }, 2022: { cfs: acc(22), filed: "20220512" }, 2023: { cfs: acc(30), filed: "20230512" }, 2024: { cfs: acc(b2024), filed: "20240514" } }),
  ];
  const rowA = (qs: QuarterFin[], q3s: QuarterFin[] = []) => buildRowsQ1(cs, qs, [2023], q3s).find((r) => r.companyId === "A")!;

  it("직전 4분기 매출 증가율 = (연간 − 3분기 누적)의 전년 대비, 네 숫자 같은 기준일 때만", () => {
    const r = rowA(q1s(28), [q3("A", { 2022: { v: 80, filed: "20221114" }, 2023: { v: 84, filed: "20231114" } })]);
    expect(r.features.q4_g).toBeCloseTo(36 / 30 - 1, 6); // 4분기 2023 = 120−84, 2022 = 110−80
    expect(r.sources?.q4_g).toBe("20240320"); // 가장 늦은 출처 = 2023 사업보고서
    const ofs = rowA(q1s(28), [q3("A", { 2022: { v: 80, filed: "20221114", ofs: true }, 2023: { v: 84, filed: "20231114", ofs: true } })]);
    expect(ofs.features.q4_g).toBeNull(); // 연간은 연결, 3분기는 별도
    expect(rowA(q1s(28)).features.q4_g).toBeNull(); // 3분기 자료 없음
  });
  it("회귀: 예측 시점 뒤에 낸 3분기 보고서는 쓰지 않는다 (값을 바꿔도 특징 그대로)", () => {
    const late = (v: number) => [q3("A", { 2022: { v: 80, filed: "20221114" }, 2023: { v, filed: "20240601" } })];
    const r1 = rowA(q1s(28), late(84));
    const r2 = rowA(q1s(28), late(10));
    expect(r1.features.q4_g).toBeNull();
    expect(r1.features).toEqual(r2.features);
  });
  it("성장 가속도 = 1분기 증가율 − 작년 연간 증가율, 1분기 영업이익 증가율", () => {
    const r = rowA(q1s(28));
    expect(r.features.accel).toBeCloseTo(35 / 30 - 1 - (120 / 110 - 1), 6);
    expect(r.features.q1_oi_g).toBeCloseTo(3.5 / 3 - 1, 6);
    expect(r.sources?.accel).toBe("20240514");
  });
  it("1분기 영업이익 증가율: 기준이 다르거나 전년 1분기 영업이익이 0 이하면 빈 값", () => {
    const qs = [qf("A", "26", { 2023: { cfs: acc(30, { operatingIncome: -1 }), filed: "20230512" }, 2024: { cfs: acc(35), filed: "20240514" } })];
    expect(rowA(qs).features.q1_oi_g).toBeNull();
    const mixed = [qf("A", "26", { 2023: { ofs: acc(30), filed: "20230512" }, 2024: { cfs: acc(35), filed: "20240514" } })];
    expect(rowA(mixed).features.q1_oi_g).toBeNull();
  });
  it("계절성: 과거 3년 평균 1분기 비중, 1분기 ÷ 비중으로 추정한 연간의 업종 대비 증가율", () => {
    const r = rowA(q1s(28));
    const share = (25 / 100 + 22 / 110 + 30 / 120) / 3;
    expect(r.features.q1_share).toBeCloseTo(share, 6);
    const estA = 35 / share / 120 - 1;
    const estB = 28 / share / 120 - 1;
    expect(r.features.est_rel).toBeCloseTo(estA - (estA + estB) / 2, 6); // 업종 5곳 미만 → 전체 중앙값
    // 비중을 낼 수 있는 해가 1년뿐이면 만들지 않는다
    const one = [qf("A", "26", { 2023: { cfs: acc(30), filed: "20230512" }, 2024: { cfs: acc(35), filed: "20240514" } })];
    expect(rowA(one).features.q1_share).toBeNull();
    expect(rowA(one).features.est_rel).toBeNull();
  });
  it("업종 1분기 중앙값과 전년(전년 1분기 시점) 대비 변화", () => {
    const r = rowA(q1s(28));
    const med = (35 / 30 - 1 + (28 / 30 - 1)) / 2;
    expect(r.features.ind_q1_med).toBeCloseTo(med, 6);
    expect(r.features.ind_q1_med_chg).toBeCloseTo(med - (30 / 22 - 1), 6);
    expect(r.features.q1_rel).toBeCloseTo(35 / 30 - 1 - med, 6); // 기존 특징은 그대로
  });
  it("회귀: 1분기 기한 뒤에 낸 1분기 보고서로는 추가 특징을 만들지 않는다", () => {
    const r1 = rowA(q1s(28, "20240520"));
    const r2 = rowA([qf("A", "26", { 2021: { cfs: acc(25), filed: "20210512" }, 2022: { cfs: acc(22), filed: "20220512" }, 2023: { cfs: acc(30), filed: "20230512" }, 2024: { cfs: acc(999), filed: "20240520" } }), q1s(28)[1]]);
    for (const k of ["accel", "est_rel", "q1_oi_g"] as const) expect(r1.features[k]).toBeNull();
    expect(r1.features).toEqual(r2.features);
    expect(() => assertNoLeak([r1, r2], q1AsOf)).not.toThrow();
  });
  it("assertNoLeak은 추가 특징을 하나씩 검사한다 (출처가 늦거나, 값이 있는데 출처가 없으면 실패)", () => {
    const r = rowA(q1s(28), [q3("A", { 2022: { v: 80, filed: "20221114" }, 2023: { v: 84, filed: "20231114" } })]);
    expect(() => assertNoLeak([r], q1AsOf)).not.toThrow();
    expect(() => assertNoLeak([{ ...r, sources: { ...r.sources, q4_g: "20240601" } }], q1AsOf)).toThrow(/q4_g 20240601/);
    expect(() => assertNoLeak([{ ...r, sources: { ...r.sources, est_rel: undefined } }], q1AsOf)).toThrow(/est_rel 출처 날짜 없음/);
  });
});
