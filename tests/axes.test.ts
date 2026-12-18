// "다섯 가지로 본 이 회사" (12/18): 순위·3등분·문장 규칙, 실제 데이터에서 축 순위가 업종 회사 목록과 맞는지
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AXES, axisLine, axisValues, levelOf, mismatchLine, rankIn, rankSummary, rankText, type AxisRank } from "@/lib/axes";
import type { FeatureRow } from "@/lib/features";
import { companyDetail, growthData } from "@/lib/growth";

const ax = (key: AxisRank["key"], level: AxisRank["level"], scope: AxisRank["scope"] = "업종"): AxisRank => ({
  key,
  name: AXES.find((a) => a.key === key)!.name,
  value: 1,
  scope,
  n: 9,
  rank: 1,
  topPct: null,
  level,
});

describe("순위와 3등분", () => {
  it("1위가 가장 좋고 같은 값은 같은 순위, 재무 안정성은 낮을수록 좋다", () => {
    expect(rankIn(0.3, [0.1, 0.3, 0.3, 0.5], "high")).toBe(2);
    expect(rankIn(0.1, [0.1, 0.3, 0.5], "high")).toBe(3);
    expect(rankIn(0.1, [0.1, 0.3, 0.5], "low")).toBe(1);
  });
  it("N/3 이하 상, 2N/3 초과 하", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9].map((r) => levelOf(r, 9)).join("")).toBe("상상상중중중하하하");
    expect([1, 2, 3, 4, 5].map((r) => levelOf(r, 5)).join("")).toBe("상중중하하");
  });
  it("매출 흐름은 직전 4분기와 작년 연간 증가율의 평균, 하나만 있으면 그 값. 수익성 변화는 전년 1분기 대비", () => {
    const p = { q1_g: 0.1, q4_g: 0.2, g1: 0.1, q1_margin: 0.08, q1_margin_prev: 0.05, debt_ratio: 1.2 };
    expect(axisValues(p).flow).toBeCloseTo(0.15, 9);
    expect(axisValues({ ...p, q4_g: null }).flow).toBe(0.1);
    expect(axisValues(p).marginChg).toBeCloseTo(0.03, 9);
    expect(axisValues({ ...p, q1_margin_prev: null }).marginChg).toBeNull();
  });
});

describe("문장", () => {
  it("첫 화면 순위 한 줄: 같은 업종 N곳 중 · 1분기 매출 증가 M위 · 이익률 M위 · 빚 부담", () => {
    const r = (key: AxisRank["key"], rank: number, level: AxisRank["level"], n = 10, scope: AxisRank["scope"] = "업종"): AxisRank => ({ ...ax(key, level, scope), n, rank, topPct: scope === "전체" ? 20 : null });
    expect(rankSummary([r("start", 6, "중"), r("flow", 6, "중"), r("margin", 3, "상", 9), r("marginChg", 2, "상"), r("stability", 7, "하")])).toBe("같은 업종 10곳 중 · 1분기 매출 증가 6위 · 이익률 3위 · 빚 부담 많은 편");
    expect(rankSummary([r("start", 2, "상", 600, "전체"), r("flow", 1, "상"), r("margin", 9, "중", 600, "전체"), r("marginChg", 1, "상"), r("stability", 1, "상", 600, "전체")])).toBe("전체 상장사 기준 · 1분기 매출 증가 상위 20% · 이익률 상위 20% · 빚 부담 적은 편");
  });
  it("업종 N곳 중 M위 / 전체 상장사 기준 / 자료 없음", () => {
    expect(rankText({ ...ax("start", "상"), n: 12, rank: 3 })).toBe("업종 12곳 중 3위");
    expect(rankText({ ...ax("start", "상", "전체"), topPct: 20 })).toBe("전체 상장사 기준 상위 20% (업종 회사가 5곳 미만)");
    expect(rankText({ ...ax("start", null, null) })).toBe("자료 없음");
    expect(axisLine("stability", { q1_g: null, q4_g: null, g1: null, q1_margin: null, q1_margin_prev: null, debt_ratio: 1.5 })).toBe("1분기 말 부채가 자본의 150%예요 (낮을수록 안정적)");
  });
  it("엇갈림 한 줄: 성장 쪽인데 수익성(1분기 영업이익률) 하위일 때만", () => {
    const axes = [ax("start", "상"), ax("margin", "하"), ax("stability", "중")];
    expect(mismatchLine("up", false, axes)).toBe("매출은 더 늘 것 같지만 이익률은 업종 하위예요");
    expect(mismatchLine("up", false, [ax("margin", "하", "전체")])).toBe("매출은 더 늘 것 같지만 이익률은 전체 상장사 기준 하위예요");
    expect(mismatchLine("up", false, [ax("marginChg", "하"), ax("stability", "하")])).toBeNull(); // 다른 축은 보지 않음
    expect(mismatchLine("down", false, [ax("margin", "상")])).toBeNull(); // 비성장 쪽은 없음
    expect(mismatchLine("up", false, [ax("start", "하")])).toBeNull();
    expect(mismatchLine("up", true, axes)).toBeNull(); // 보류
    expect(mismatchLine("unclear", false, axes)).toBeNull();
  });
});

const ROOT = join(__dirname, "..");
const ready = existsSync(join(ROOT, "data", "card-q1.json")) && existsSync(join(ROOT, "data", "features-q1.json"));
describe.skipIf(!ready)("축 순위 = 같은 예측 시점·같은 업종 회사 목록에서 다시 센 순위 (실제 데이터)", () => {
  it("예측한 모든 회사·다섯 축에서 N·M·상중하가 행에서 다시 센 값과 같고, 매출 출발의 업종 회사는 업종 비교 목록과 같다", () => {
    const rows = (JSON.parse(readFileSync(join(ROOT, "data", "features-q1.json"), "utf-8")) as { rows: FeatureRow[] }).rows;
    const key = (r: FeatureRow) => `${r.companyId}:${r.year}`;
    const byKey = new Map(rows.map((r) => [key(r), r]));
    const val = (r: FeatureRow, k: string): number | null => {
      const f = r.features;
      const prev = byKey.get(`${r.companyId}:${r.year - 1}`);
      if (k === "start") return f.q1_g ?? null;
      if (k === "flow") {
        const v = [f.q4_g, f.g1].filter((x): x is number => x !== null && x !== undefined);
        return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
      }
      if (k === "margin") return f.q1_margin ?? null;
      if (k === "marginChg") return f.q1_margin != null && prev?.features.q1_margin != null ? f.q1_margin - prev.features.q1_margin : null;
      return f.debt_ratio ?? null;
    };
    const ok = growthData().companies.filter((s) => s.status === "ok");
    let checked = 0;
    let fallback = 0;
    let missing = 0;
    for (const s of ok) {
      const d = companyDetail(s.companyId)!;
      const fa = d.fiveAxes!;
      expect(fa).not.toBeNull();
      expect(fa.year).toBe(s.year);
      for (const a of fa.axes) {
        const def = AXES.find((x) => x.key === a.key)!;
        expect(s.axes![a.key]).toBe(a.level); // 거르기용 요약과 카드가 같다
        const me = byKey.get(`${s.companyId}:${s.year}`)!;
        const v = val(me, a.key);
        if (v === null) {
          expect(a.scope).toBeNull();
          expect(a.level).toBeNull();
          missing++;
          continue;
        }
        const yearRows = rows.filter((r) => r.year === s.year);
        const sameRows = yearRows.filter((r) => r.industry === me.industry && val(r, a.key) !== null);
        const pool = sameRows.length >= 5 ? sameRows : yearRows.filter((r) => val(r, a.key) !== null);
        const better = pool.filter((r) => (def.better === "high" ? val(r, a.key)! > v + 1e-9 : val(r, a.key)! < v - 1e-9)).length;
        expect(a.scope).toBe(sameRows.length >= 5 ? "업종" : "전체");
        expect(a.n).toBe(pool.length);
        expect(a.rank).toBe(better + 1);
        expect(a.level).toBe(levelOf(better + 1, pool.length));
        if (a.scope === "전체") fallback++;
        // 매출 출발의 업종 회사 = 카드 "업종 비교" 목록(그 예측 시점 1분기 업종 중앙값에 들어간 회사)
        if (a.key === "start" && a.scope === "업종" && d.card?.peers.scope === "업종") {
          expect(new Set(sameRows.map((r) => r.companyId))).toEqual(new Set(d.card.peers.list.map((p) => p.companyId)));
        }
        checked++;
      }
    }
    console.log(`축 순위 확인 ${checked}개 (전체 상장사 기준 ${fallback}개, 자료 없음 ${missing}개), 회사 ${ok.length}곳`);
    expect(checked).toBeGreaterThan(3000);
  }, 60_000); // 실제 데이터 전체를 다시 세므로 기본 5초보다 길게 (병렬 실행에서 5.4초로 시간 초과가 한 번 났음)
});
