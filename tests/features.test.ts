// 재무 수집 규칙(lib/financials.ts)과 특징·라벨(lib/features.ts). 네트워크 없음.
import { describe, expect, it } from "vitest";
import { cutoffOf, deadlineOf, exclusion, isAmendment, NO_REVENUE, originalFilings, pickYear, reportYear, withApiFiled, type CompanyFin } from "@/lib/financials";
import { assertNoLeak, buildRows, featuresAt, growth, median } from "@/lib/features";

describe("재무 수집 규칙", () => {
  it("연결이 있으면 연결, 없으면 별도. 계정 이름 변형과 쉼표 숫자를 읽고, 없는 계정은 null", () => {
    const rows = [
      { fs_div: "OFS", account_nm: "매출액", thstrm_amount: "10" },
      { fs_div: "CFS", account_nm: "매출액", thstrm_amount: "1,000", rcept_no: "20250311000001" },
      { fs_div: "CFS", account_nm: "영업이익(손실)", thstrm_amount: "-50" },
      { fs_div: "CFS", account_nm: "당기순이익(손실)", thstrm_amount: "30" },
      { fs_div: "CFS", account_nm: "당기순이익(손실)", thstrm_amount: "30" },
    ];
    expect(pickYear(rows)).toEqual({ fs: "연결", revenue: 1000, operatingIncome: -50, netIncome: 30, rcept_no_api: "20250311000001" });
    expect(pickYear([{ fs_div: "OFS", account_nm: "영업이익", thstrm_amount: "5" }])).toMatchObject({ fs: "별도", revenue: null, netIncome: null });
    expect(pickYear([])).toBeNull();
  });
  it("공시일: 대괄호 머리(정정·추가)가 없는 최초 제출본 중 가장 이른 접수일, 사업연도별", () => {
    const f = originalFilings([
      { report_nm: "[기재정정]사업보고서 (2018.12)", rcept_no: "20211210000001", rcept_dt: "20211210" },
      { report_nm: "사업보고서 (2018.12)", rcept_no: "20190329000002", rcept_dt: "20190329" },
      { report_nm: "사업보고서 (2019.12)", rcept_no: "20200330000003", rcept_dt: "20200330" },
      { report_nm: "[첨부추가]사업보고서 (2019.12)", rcept_no: "20200401000004", rcept_dt: "20200401" },
      { report_nm: "[기재정정]사업보고서 (2020.12)", rcept_no: "20210601000005", rcept_dt: "20210601" },
    ]);
    expect(Object.fromEntries(Object.entries(f).map(([y, x]) => [y, x.rcept_dt]))).toEqual({ 2018: "20190329", 2019: "20200330" }); // 2020은 최초본이 없어 비움
    expect(isAmendment(" [기재정정]사업보고서 (2018.12)")).toBe(true);
    expect(reportYear("사업보고서 (2025.12)")).toBe(2025);
  });
  it("받은 해 전부에 매출액이 없을 때만 제외 (지주회사도 매출액이 있으면 포함)", () => {
    const y = (revenue: number | null) => ({ fs: "연결" as const, revenue, operatingIncome: 1, netIncome: 1, rcept_no_api: "", filed: "20250301", report_nm: "", rcept_no: "" });
    expect(exclusion({ years: { 2023: y(null), 2024: y(null) } })).toBe(NO_REVENUE);
    expect(exclusion({ years: { 2023: y(null), 2024: y(5) } })).toBeUndefined();
    expect(exclusion({ years: {} })).toBeUndefined();
  });
});

// ───── 특징·라벨 ─────
type Y = { rev: number | null; oi?: number | null; ni?: number | null; filed: string | null };
function co(id: string, ind: string, ys: Record<number, Y>): CompanyFin {
  return {
    companyId: id,
    name: id,
    induty_code: ind,
    years: Object.fromEntries(
      Object.entries(ys).map(([k, v]) => [
        k,
        { fs: "연결", revenue: v.rev, operatingIncome: v.oi ?? null, netIncome: v.ni ?? null, rcept_no_api: "", filed: v.filed, report_nm: null, rcept_no: null },
      ]),
    ),
  };
}
const yrs = (base: number[], filedDay = "0315") => Object.fromEntries(base.map((rev, i) => [2015 + i, { rev, oi: rev / 10, ni: 1, filed: `${2016 + i}${filedDay}` }]));

describe("특징 계산", () => {
  it("증가율·3년 연평균·영업이익률·변화·흑자", () => {
    const a = co("A", "26", { 2015: { rev: 100, oi: 10, ni: 1, filed: "20160315" }, 2016: { rev: 110, oi: 11, ni: 2, filed: "20170315" }, 2017: { rev: 121, oi: 24.2, ni: 3, filed: "20180315" }, 2018: { rev: 133.1, oi: 13.31, ni: -1, filed: "20190315" } });
    const f = featuresAt(a, 2018, [a])!;
    expect(f.features.g1).toBeCloseTo(0.1, 6);
    expect(f.features.g1_prev).toBeCloseTo(0.1, 6);
    expect(f.features.g3).toBeCloseTo(0.1, 6);
    expect(f.features.margin).toBeCloseTo(0.1, 6);
    expect(f.features.margin_chg).toBeCloseTo(-0.1, 6);
    expect(f.features.profit).toBe(0);
    expect(growth(5, 0)).toBeNull();
    expect(median([3, 1, 2, 10])).toBe(2.5);
  });
  it("업종 5곳 이상이면 업종 중앙값, 미만이면 전체 중앙값", () => {
    const ind26 = [0.1, 0.2, 0.3, 0.4, 0.5].map((g, i) => co(`I${i}`, "26111", { 2019: { rev: 100, filed: "20200301" }, 2020: { rev: 100 * (1 + g), filed: "20210301" } }));
    const small = co("S", "99", { 2019: { rev: 100, filed: "20200301" }, 2020: { rev: 200, filed: "20210301" } });
    const all = [...ind26, small];
    expect(featuresAt(ind26[0], 2020, all)!.median).toEqual({ scope: "업종", value: 0.3, n: 5 });
    const s = featuresAt(small, 2020, all)!;
    expect(s.median).toEqual({ scope: "전체", value: 0.35, n: 6 });
    expect(s.features.rel_g1).toBeCloseTo(0.65, 6);
  });
  it("공시일을 모르는 해는 특징을 만들지 않는다", () => {
    expect(featuresAt(co("A", "26", { 2019: { rev: 1, filed: "20200301" }, 2020: { rev: 2, filed: null } }), 2020, [])).toBeNull();
  });
  it("라벨: t+1 증가율이 같은 해 업종 중앙값보다 높으면 1, 같거나 낮으면 0, t+1이 없으면 null", () => {
    const g = [0.1, 0.2, 0.3, 0.4, 0.5];
    const cs = g.map((x, i) => co(`I${i}`, "26", { 2019: { rev: 100, filed: "20200301" }, 2020: { rev: 100, filed: "20210301" }, 2021: { rev: 100 * (1 + x), filed: "20220301" } }));
    const rows = buildRows(cs, [2020, 2021]);
    expect(rows.filter((r) => r.year === 2020).map((r) => r.label)).toEqual([0, 0, 0, 1, 1]);
    expect(rows.filter((r) => r.year === 2021).every((r) => r.label === null)).toBe(true);
  });
});

describe("회귀: 예측 시점 이후 데이터가 특징에 들어가면 실패", () => {
  const base = () => [
    co("A", "26", yrs([100, 110, 120, 130, 150, 160], "0310")),
    co("B", "26", yrs([100, 90, 95, 100, 105, 200])),
    co("C", "26", yrs([50, 60, 70, 80, 90, 100])),
    // D의 2018년 보고서는 4월 1일 뒤(5월 20일)에 냈다 → 2018년 업종 중앙값·특징·학습에서 빠진다
    co("D", "26", { ...yrs([10, 20, 30, 40, 50, 60]), 2018: { rev: 40, oi: 4, ni: 1, filed: "20190520" } }),
    // E는 A보다 늦게(3월 31일) 냈지만 4월 1일 전이므로 A의 중앙값에 들어간다 (공통 시점)
    co("E", "26", { ...yrs([30, 30, 30, 30, 30, 30]), 2018: { rev: 33, oi: 3, ni: 1, filed: "20190331" } }),
  ];
  const at = (cs: CompanyFin[]) => featuresAt(cs[0], 2018, cs)!;

  it("예측 시점은 모든 회사 공통 t+1년 4월 1일, 그 전에 낸 회사는 자기보다 늦게 냈어도 중앙값에 들어간다", () => {
    const f = at(base());
    expect(f.asOf).toBe("20190401");
    expect(f.filed).toBe("20190310");
    expect(f.median.n).toBe(4); // A·B·C·E (D 제외)
    const e = base();
    e[4].years["2018"].revenue = 1e9; // E의 t년 값을 바꾸면 A의 중앙값이 바뀐다
    expect(at(e).median.value).not.toEqual(f.median.value);
  });
  it("예측 시점(2019.04.01) 이후에 낸 회사는 그 해 특징·학습에서 빠지고 제외 수로 센다", () => {
    const cs = base();
    expect(featuresAt(cs[3], 2018, cs)).toBeNull();
    const rows = buildRows(cs, [2018]);
    expect(rows.map((r) => r.companyId)).toEqual(["A", "B", "C", "E"]);
    expect(rows.skipped?.[2018]).toEqual({ "공시일 없음": 0, "예측 시점 이후 제출": 1 });
  });
  it("미래 값(t+1 이후 해, 4월 1일 뒤에 낸 다른 회사 보고서)을 바꿔도 특징은 그대로", () => {
    const before = at(base());
    const changed = base();
    changed[0].years["2019"].revenue = 999999; // A의 t+1
    changed[1].years["2020"].revenue = 1; // B의 t+2
    changed[3].years["2018"].revenue = 1e9; // D의 t년 값이지만 4월 1일 뒤에 냄
    expect(at(changed)).toEqual(before);
    expect(before.sourceMax <= before.asOf).toBe(true);
  });
  it("과거 값을 바꾸면 특징이 바뀐다 (검사 자체가 동작하는지)", () => {
    const changed = base();
    changed[0].years["2017"].revenue = 1;
    expect(at(changed).features.g1).not.toEqual(at(base()).features.g1);
  });
  it("전체 행 검사: 정상 데이터는 통과, 공시일 뒤 값이 들어간 행이 있으면 멈춘다", () => {
    const rows = buildRows(base(), [2016, 2017, 2018, 2019]);
    expect(() => assertNoLeak(rows)).not.toThrow();
    expect(() => assertNoLeak([{ ...rows[0], sourceMax: "29991231" }])).toThrow(/공시일 이후 데이터/);
    expect(() => assertNoLeak([{ ...rows[0], filed: "29991231" }])).toThrow(/공시일 이후 데이터/);
    expect(() => assertNoLeak([{ ...rows[0], asOf: "29991231" }])).toThrow(/공시일 이후 데이터/); // 시점을 늦춰 잡아도 실패
  });
});

describe("예측 시점 = max(t+1년 4월 1일, 법정 제출 기한)", () => {
  it("법정 기한: 12월 31일 후 90일째 날(평년 3/31, 윤년 3/30), 토·일이면 다음 월요일", () => {
    expect(deadlineOf(2017)).toBe("20180402"); // 2018.03.31 토
    expect(deadlineOf(2018)).toBe("20190401"); // 2019.03.31 일
    expect(deadlineOf(2019)).toBe("20200330"); // 윤년, 월요일
    expect(deadlineOf(2023)).toBe("20240401"); // 윤년 3/30 토
    expect(deadlineOf(2024)).toBe("20250331");
  });
  it("2017 사업연도만 4월 2일, 나머지는 4월 1일", () => {
    expect(cutoffOf(2017)).toBe("20180402");
    for (const t of [2015, 2016, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025]) expect(cutoffOf(t)).toBe(`${t + 1}0401`);
  });
  it("회귀: 2018.04.02(기한 당일)에 낸 2017 최초 제출본은 특징에 들어간다", () => {
    const late = co("L", "26", { 2016: { rev: 100, filed: "20170331" }, 2017: { rev: 120, filed: "20180402" } });
    const f = featuresAt(late, 2017, [late])!;
    expect(f).not.toBeNull();
    expect(f.asOf).toBe("20180402");
    expect(f.features.g1).toBeCloseTo(0.2, 6);
  });
});

describe("최초 제출본을 못 찾은 해: 주요계정 접수일로 대신", () => {
  const base = () => co("A", "26", { 2023: { rev: 90, filed: "20240315" }, 2024: { rev: 100, filed: null } });
  const withApi = (rcept: string) => {
    const c = base();
    c.years["2024"].rcept_no_api = rcept;
    return withApiFiled(c);
  };
  it("주요계정 접수일이 예측 시점 이전이면 그 날을 공시일로 쓰고 표시를 남긴다", () => {
    const c = withApi("20250312000986");
    expect(c.years["2024"]).toMatchObject({ filed: "20250312", filedFrom: "주요계정" });
    expect(featuresAt(c, 2024, [c])).not.toBeNull();
  });
  it("예측 시점 이후(예: 8월 정정본)면 지금처럼 비워 둔다 → 그 해 제외", () => {
    const c = withApi("20250814002541");
    expect(c.years["2024"].filed).toBeNull();
    expect(featuresAt(c, 2024, [c])).toBeNull();
  });
  it("최초 제출본을 찾은 해는 바꾸지 않는다", () => {
    const c = co("A", "26", { 2024: { rev: 100, filed: "20250320" } });
    c.years["2024"].rcept_no_api = "20250301000001";
    expect(withApiFiled(c)).toBe(c);
  });
});
