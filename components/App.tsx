"use client";
// 12/15 Must 6·7: 회사 검색 → 회사 카드(추이 차트, 업종 중앙값 비교, 예측과 판단 경로, 모델 시험 성적),
// 예측 결과로 거르기, 관심 회사 저장(localStorage). 모든 화면에 유의사항.
import { useEffect, useMemo, useState } from "react";
import { getJson } from "@/lib/client-api";
import { ALL_LABELS, AS_OF_TEXT, type AnyFeature, type Mode } from "@/lib/features";
import { industryName, won } from "@/lib/format";
import type { BandActual, Compared, Detail, GrowthData, ModelInfo, Summary } from "@/lib/growth";
import { searchByName } from "@/lib/search";
import { EMPTY_IDS, KEYS, usePersisted } from "@/lib/store";
import { BAND_LABEL, type Band, type Metrics, type Prediction, type Significance } from "@/lib/tree";
import { BarChart, LineChart, SERIES } from "./charts";

export const DISCLAIMER = "DART 공시 기준 정보이며 투자 권유가 아닙니다";
export const NUMBERS_NOTE = "숫자는 DART 사업보고서·분기보고서 주요계정의 정정 반영 숫자(시점은 최초 제출일 기준)입니다.";

type View = "search" | "filter" | "watch";

// ───── 표기 ─────
const pct = (v: number | null | undefined, d = 1) => (v === null || v === undefined ? "없음" : `${(v * 100).toFixed(d)}%`);
const pp = (v: number | null | undefined) => (v === null || v === undefined ? "없음" : `${v > 0 ? "+" : ""}${(v * 100).toFixed(1)}%p`);
const date = (s: string | null | undefined) => (s && s.length === 8 ? `${s.slice(0, 4)}.${s.slice(4, 6)}.${s.slice(6)}` : "없음");
const money = (v: number | null | undefined) => (v === null || v === undefined ? "없음" : won(v));
/** McNemar p 표기: 0.001 미만은 "p<0.001" */
export const pText = (p: number) => (p < 0.001 ? "p<0.001" : `p=${p.toFixed(3)}`);
/** 모델 설명: "B+1분기+전부−업종 흐름" → "B안 바탕 · 특징 묶음 1분기+전부−업종 흐름" ("…안" 꼬리 정리) */
const planText = (plan: string) => {
  const i = plan.indexOf("+");
  return i < 0 ? `${plan}안` : `${plan.slice(0, i)}안 바탕 · 특징 묶음 ${plan.slice(i + 1)}`;
};
const TEST_USE = "시험 연도(2023~2024)는 개발 중 4번 사용, 사후 비교 1번";
const SURVIVOR = "현재 상장사만으로 학습·평가(생존 편향)";
export function featureValue(f: AnyFeature, v: number | null | undefined): string {
  if (v === null || v === undefined) return "없음";
  if (f === "profit") return v >= 0.5 ? "흑자" : "적자";
  if (f === "margin_chg" || f === "accel" || f === "ind_q1_med_chg") return pp(v); // 비율끼리의 차이
  return pct(v);
}
const dartLink = (rcept_no: string) => `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${rcept_no}`;
const basis = (mode: Mode, year: number, filed: string | null, predictAt: string | null) =>
  mode === "q1"
    ? `${year}년 사업보고서(${date(filed)})와 ${year + 1}년 1분기 보고서 기준 (예측 시점 ${date(predictAt)}), ${year + 1}년 매출 성장 예측`
    : `${year}년 사업보고서(${date(filed)}) 기준, ${year + 1}년 매출 성장 예측`;
const HELD_TEXT = "1분기·계절성 값이 없어 예측하지 않음";

type Rates = BandActual | null;
/** 세 칸 옆 숫자: 잎 비율 대신 롤링 검증(2019~2022)에서 그 칸의 실제 성장 비율 (없으면 가짜 데이터 화면처럼 잎 비율) */
const bandRate = (rates: Rates, band: Band) => rates?.[BAND_LABEL[band] as keyof BandActual]?.actual_growth_rate ?? null;
function PredBadge({ s, rates }: { s: Summary; rates: Rates }) {
  if (s.status !== "ok" || !s.band) return <span className="badge">예측 안 함</span>;
  const r = rates ? bandRate(rates, s.band) : s.ratio;
  return (
    <span className={`badge ${s.band}`} title={rates ? "롤링 검증(2019~2022)에서 이 칸 회사가 실제로 업종 중앙값보다 높게 성장한 비율" : "잎의 비율"}>
      {BAND_LABEL[s.band]}
      {s.held ? " · 값 없음" : ""} {rates ? `· 실제 성장 ${pct(r, 0)}` : pct(r, 0)}
    </span>
  );
}

/** 잎 설명: "과거 비슷한 사례 N건(회사 M곳) 중 X%" */
const caseLine = (p: Prediction) => `과거 비슷한 사례 ${p.samples.toLocaleString()}건${p.companies !== null ? `(회사 ${p.companies.toLocaleString()}곳)` : ""} 중 ${pct(p.ratio, 0)}`;

/** 성적 줄: "연간만 54.9%* → 1분기 71.3% → 1분기+추가 특징(…) 71.7%" (*는 조건이 다름) */
const historyText = (m: ModelInfo) => (m.history || []).map((h) => `${h.name} ${pct(h.accuracy)}${h.note ? "*" : ""}`).join(" → ");
const historyNotes = (m: ModelInfo) => (m.history || []).filter((h) => h.note).map((h) => `* ${h.name}: ${h.note}`);

/** 예측 옆 한 줄: 시험 정확도, 단순 규칙, 차이 유의성 */
function sigLine(m: ModelInfo): string {
  if (m.history && m.compared) {
    const rule = m.compared[1];
    const g = rule.significance;
    const line = `시험 정확도(${m.test_years.join("~")}): ${historyText(m)}`;
    return g
      ? `${line}. 1분기 단순 규칙 ${pct(rule.test.accuracy)}과의 차이는 ${g.significant ? "통계적으로 유의함" : "통계적으로 유의하지 않음"} (McNemar ${pText(g.mcnemar.p_value)}, 95% 신뢰구간 ${pp(g.bootstrap_ci95.low)}~${pp(g.bootstrap_ci95.high)}). ${SURVIVOR}.`
      : `${line}. ${SURVIVOR}.`;
  }
  const head = `이 모델의 시험 정확도 ${pct(m.test.accuracy)}, 단순 규칙 ${pct(m.baseline_test.accuracy)}`;
  const g: Significance | null = m.significance;
  if (!g) return `${head}, 차이 유의성 계산 없음`;
  return `${head}, 차이 ${g.significant ? "통계적으로 유의함" : "통계적으로 유의하지 않음"} (McNemar ${pText(g.mcnemar.p_value)}, 95% 신뢰구간 ${pp(g.bootstrap_ci95.low)}~${pp(g.bootstrap_ci95.high)})`;
}

function Star({ id, watch, toggle }: { id: string; watch: string[]; toggle: (id: string) => void }) {
  const on = watch.includes(id);
  return (
    <button type="button" className="star" aria-pressed={on} aria-label={on ? "관심 회사에서 빼기" : "관심 회사에 저장"} title={on ? "관심 회사에서 빼기" : "관심 회사에 저장"} onClick={() => toggle(id)}>
      {on ? "★" : "☆"}
    </button>
  );
}

function CompanyList({ items, open, watch, toggle, rates }: { items: Summary[]; open: (id: string) => void; watch: string[]; toggle: (id: string) => void; rates: Rates }) {
  return (
    <div>
      {items.map((s) => (
        <div key={s.companyId} className="row">
          <button type="button" className="row-main" onClick={() => open(s.companyId)}>
            <span className="nm">{s.name}</span>
            <span className="muted">
              {industryName(s.induty_code) || `업종 ${s.industry}`}
              {s.year !== null ? ` · ${s.year}년 보고서 기준` : ""}
              {s.operatingProfit !== null ? ` · 영업${s.operatingProfit ? "흑자" : "적자"}` : ""}
            </span>
          </button>
          <PredBadge s={s} rates={rates} />
          <Star id={s.companyId} watch={watch} toggle={toggle} />
        </div>
      ))}
    </div>
  );
}

// ───── 화면 ─────
function SearchView({ data, open, watch, toggle }: { data: GrowthData; open: (id: string) => void; watch: string[]; toggle: (id: string) => void }) {
  const [q, setQ] = useState("");
  const hits = useMemo(() => searchByName(data.companies, q), [data.companies, q]);
  return (
    <section className="art">
      <label className="f" htmlFor="q">
        회사 이름
      </label>
      <input id="q" className="t" value={q} onChange={(e) => setQ(e.target.value)} placeholder="예: 전자" autoComplete="off" maxLength={40} />
      {q.trim() && !hits.length && (
        <p className="warn" role="status" style={{ marginTop: 16 }}>
          &lsquo;{q.trim()}&rsquo;에 해당하는 회사가 없습니다. 후보 풀({data.companies.length}곳) 안에서만 찾습니다. 이름을 다시 확인해 주세요.
        </p>
      )}
      {hits.length > 0 && (
        <>
          <p className="muted" style={{ margin: "16px 0 4px" }}>
            {hits.length}곳{hits.length > 50 ? " (앞 50곳만 보임, 더 좁혀 주세요)" : ""}
          </p>
          <CompanyList items={hits.slice(0, 50)} open={open} watch={watch} toggle={toggle} rates={data.model?.band_rates ?? null} />
        </>
      )}
      {!q.trim() && <p className="muted" style={{ marginTop: 12 }}>회사 이름 일부를 입력하면 바로 찾습니다.</p>}
    </section>
  );
}

function FilterView({ data, open, watch, toggle }: { data: GrowthData; open: (id: string) => void; watch: string[]; toggle: (id: string) => void }) {
  const [pred, setPred] = useState<"all" | Band>("up");
  const [op, setOp] = useState(true);
  const [net, setNet] = useState(false);
  const predicted = data.companies.filter((s) => s.status === "ok");
  const items = predicted
    .filter((s) => pred === "all" || s.band === pred)
    .filter((s) => !op || s.operatingProfit === true)
    .filter((s) => !net || s.netProfit === true)
    .sort((a, b) => (b.ratio ?? 0) - (a.ratio ?? 0) || a.name.localeCompare(b.name, "ko"));
  return (
    <section className="art">
      <div className="chips" role="group" aria-label="예측 결과">
        {(
          [
            ["up", `${BAND_LABEL.up} (60% 이상)`],
            ["unclear", `${BAND_LABEL.unclear} (40~60%${data.mode === "q1" ? " 또는 값 없음" : ""})`],
            ["down", `${BAND_LABEL.down} (40% 미만)`],
            ["all", "전체"],
          ] as const
        ).map(([k, t]) => (
          <button key={k} type="button" className="chip" aria-pressed={pred === k} onClick={() => setPred(k)}>
            {t}
          </button>
        ))}
      </div>
      <div className="inl" style={{ gap: 20, margin: "8px 0 4px" }}>
        <label className="check">
          <input type="checkbox" checked={op} onChange={(e) => setOp(e.target.checked)} /> 영업이익 흑자
        </label>
        <label className="check">
          <input type="checkbox" checked={net} onChange={(e) => setNet(e.target.checked)} /> 순이익 흑자
        </label>
      </div>
      <p className="muted" style={{ margin: "12px 0 4px" }}>
        {items.length}곳 · 예측한 회사 {predicted.length}곳 중 (예측하지 않은 {data.companies.length - predicted.length}곳은 빠짐) · 잎의 비율이 높은 순
      </p>
      {items.length ? <CompanyList items={items.slice(0, 100)} open={open} watch={watch} toggle={toggle} rates={data.model?.band_rates ?? null} /> : <p className="empty">조건에 맞는 회사가 없습니다.</p>}
      {items.length > 100 && <p className="muted">앞 100곳만 보입니다. 조건을 더 좁혀 주세요.</p>}
    </section>
  );
}

function WatchView({ data, open, watch, toggle }: { data: GrowthData; open: (id: string) => void; watch: string[]; toggle: (id: string) => void }) {
  const byId = new Map(data.companies.map((s) => [s.companyId, s]));
  const items = watch.map((id) => byId.get(id)).filter((s): s is Summary => !!s);
  const gone = watch.length - items.length;
  return (
    <section className="art">
      {items.length ? (
        <CompanyList items={items} open={open} watch={watch} toggle={toggle} rates={data.model?.band_rates ?? null} />
      ) : (
        <p className="empty">저장한 회사가 없습니다. 회사 옆 ☆를 누르면 이 브라우저에 저장됩니다.</p>
      )}
      {gone > 0 && <p className="muted">저장했지만 지금 데이터에 없는 회사 {gone}곳은 보이지 않습니다.</p>}
      <p className="muted" style={{ marginTop: 12 }}>관심 회사는 이 브라우저(localStorage)에만 저장되고 서버로 보내지 않습니다.</p>
    </section>
  );
}

function MetricsTable({ model }: { model: ModelInfo }) {
  if (model.compared) return <MetricsTableQ1 model={model} compared={model.compared} />;
  const rows: [string, Metrics][] = [
    ["결정 트리", model.test],
    ["기준선: 올해 업종 대비 성장했으면 내년도 성장", model.baseline_test],
  ];
  const better = (k: "accuracy" | "precision" | "recall") => model.test[k] > model.baseline_test[k];
  return (
    <>
      <table className="tb">
        <thead>
          <tr>
            <th>시험 {model.test_years.join("~")} ({model.test.n}행)</th>
            <th>정확도</th>
            <th>정밀도</th>
            <th>재현율</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([name, m]) => (
            <tr key={name}>
              <td>{name}</td>
              <td>{pct(m.accuracy)}</td>
              <td>{pct(m.precision)}</td>
              <td>{pct(m.recall)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted" style={{ marginTop: 8 }}>
        기준선보다 {(["accuracy", "precision", "recall"] as const).map((k) => `${{ accuracy: "정확도", precision: "정밀도", recall: "재현율" }[k]} ${better(k) ? "높음" : "높지 않음"}`).join(" · ")}.
        시험 세트의 실제 성장 비율은 {pct(model.test.positive_rate)}입니다. 기준선을 이기지 못해도 결과를 그대로 보여 줍니다.
      </p>
      {model.significance && (
        <p className="muted">
          차이 유의성: 둘 중 하나만 맞힌 행은 트리 {model.significance.mcnemar.tree_only_correct}행, 기준선 {model.significance.mcnemar.baseline_only_correct}행 → McNemar 정확 검정{" "}
          {pText(model.significance.mcnemar.p_value)}. 정확도 차이 {pp(model.significance.accuracy_diff)}의 부트스트랩 95% 신뢰구간은 {pp(model.significance.bootstrap_ci95.low)}~
          {pp(model.significance.bootstrap_ci95.high)}({model.significance.bootstrap_ci95.resamples.toLocaleString()}번)입니다. {model.significance.significant ? "통계적으로 유의한 차이입니다." : "통계적으로 유의한 차이는 아닙니다."}
        </p>
      )}
      <p className="muted">
        {planText(model.plan)} · 깊이 {model.depth} · 학습 {model.train_years[0]}~{model.train_years[model.train_years.length - 1]} · 검증 {model.valid_years.join(", ")}에서 고름 · {TEST_USE}.
        특징: {model.features.map((f) => ALL_LABELS[f]).join(", ")}
      </p>
    </>
  );
}

/** 1분기 모드 시험 성적: 같은 시험 세트에서 1분기 모델(12/15)·1분기 단순 규칙·기준선과 비교, 세 칸별 실제 성장 비율 */
function MetricsTableQ1({ model, compared }: { model: ModelInfo; compared: Compared[] }) {
  const rows: [string, Metrics][] = [["1분기+추가 특징 모델 (지금 화면 예측)", model.test], ...compared.map((c) => [c.name, c.test] as [string, Metrics])];
  return (
    <>
      {model.history && <p className="sig">{historyText(model)}</p>}
      {historyNotes(model).map((n) => (
        <p className="muted" key={n} style={{ marginTop: 0 }}>
          {n}
        </p>
      ))}
      <p className="muted">{SURVIVOR}. 후보 풀이 지금 상장된 회사라서 그동안 상장폐지된 회사는 학습·평가·업종 중앙값에서 빠져 있습니다.</p>
      <table className="tb">
        <thead>
          <tr>
            <th>시험 {model.test_years.join("~")} ({model.test.n}행)</th>
            <th>정확도</th>
            <th>정밀도</th>
            <th>재현율</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([name, m]) => (
            <tr key={name}>
              <td>{name}</td>
              <td>{pct(m.accuracy)}</td>
              <td>{pct(m.precision)}</td>
              <td>{pct(m.recall)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted" style={{ marginTop: 8 }}>
        시험 세트의 실제 성장 비율은 {pct(model.test.positive_rate)}입니다.
        {model.test_by_year ? ` 연도별 정확도: ${Object.entries(model.test_by_year).map(([y, m]) => `${y} ${pct(m.accuracy)}`).join(", ")}.` : ""}
      </p>
      {compared.map((c) =>
        c.significance ? (
          <p className="muted" key={c.name}>
            {c.name.split(":")[0]} 대비 정확도 차이 {pp(c.significance.accuracy_diff)}: 둘 중 하나만 맞힌 행은 이 모델 {c.significance.mcnemar.tree_only_correct}행, 비교 대상 {c.significance.mcnemar.baseline_only_correct}행 → McNemar{" "}
            {pText(c.significance.mcnemar.p_value)}, 부트스트랩 95% 신뢰구간 {pp(c.significance.bootstrap_ci95.low)}~{pp(c.significance.bootstrap_ci95.high)}.{" "}
            {c.significance.significant ? "통계적으로 유의한 차이입니다." : "통계적으로 유의한 차이는 아닙니다."}
          </p>
        ) : null,
      )}
      {model.bands_actual && (
        <p className="muted">
          세 칸별 시험 행과 실제 성장 비율: {Object.entries(model.bands_actual).map(([k, v]) => `${k} ${v.rows}행(실제 성장 ${pct(v.actual_growth_rate)})`).join(" · ")}.
          {model.held_test_rows !== null ? ` 판단 어려움에는 1분기·계절성 값이 없어 예측하지 않은 ${model.held_test_rows}행이 들어 있습니다.` : ""}
        </p>
      )}
      {model.confident && (
        <p className="muted">
          확신 칸 정확도 {pct(model.confident.model_accuracy)} (같은 범위 단순 규칙 {pct(model.confident.rule_accuracy)}) — 시험 후 사후 비교, 롤링 검증에서는 차이 0~1%p.
        </p>
      )}
      <p className="muted">
        {planText(model.plan)} · 깊이 {model.depth} · 학습 {model.train_years[0]}~{model.train_years[model.train_years.length - 1]} · 롤링 검증 {model.valid_years.join(", ")}에서 고름 · {TEST_USE}.
        화면 예측도 이 성적을 낸 같은 모델입니다. 특징: {model.features.map((f) => ALL_LABELS[f]).join(", ")}
      </p>
    </>
  );
}

function Card({ id, data, watch, toggle, back }: { id: string; data: GrowthData; watch: string[]; toggle: (id: string) => void; back: () => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let live = true;
    getJson<Detail>(`/api/growth/company?id=${encodeURIComponent(id)}`).then((r) => {
      if (!live) return;
      if (r.ok) setD(r.data);
      else setErr(r.message);
    });
    return () => {
      live = false;
    };
  }, [id]);

  const head = (
    <button type="button" className="lk" onClick={back} style={{ marginBottom: 16 }}>
      ← 목록으로
    </button>
  );
  if (err)
    return (
      <section className="art">
        {head}
        <p className="warn">{err}</p>
      </section>
    );
  if (!d)
    return (
      <section className="art">
        {head}
        <p className="muted">불러오는 중…</p>
      </section>
    );

  const p = d.prediction;
  const row = d.rows.find((r) => r.year === d.year) || null;
  const yNow = d.years.find((y) => y.year === d.year);
  const yPrev = d.years.find((y) => d.year !== null && y.year === d.year - 1);
  const model = data.model;
  const used = new Set(p?.path.map((s) => s.feature) || []);
  const shown = (model?.features || []).concat((["g1", "rel_g1", "margin", "margin_chg", "profit"] as AnyFeature[]).filter((f) => !model?.features.includes(f)));
  const trend = d.years.filter((y) => y.revenue !== null || y.operatingIncome !== null);

  return (
    <div className="stack">
      <section className="art">
        {head}
        <div className="co">
          <div>
            <h2 className="serif">{d.name}</h2>
            <p className="muted" style={{ margin: 0 }}>
              {industryName(d.induty_code) || "업종 이름 없음"} · 업종코드 {d.induty_code}
              {yNow ? ` · ${yNow.fs} 재무제표` : ""}
            </p>
          </div>
          <Star id={d.companyId} watch={watch} toggle={toggle} />
        </div>

        {d.status !== "ok" || !p || d.year === null ? (
          <p className="warn" role="status">
            {d.reason}
          </p>
        ) : (
          <>
            <p className="asof">{basis(data.mode, d.year, d.filed, row?.predictAt ?? null)}</p>
            {d.latestYear !== null && d.year < d.latestYear && (
              <p className="muted">
                {d.latestYear}년 사업보고서는 예측 시점({AS_OF_TEXT[data.mode]}) 뒤에 제출되었거나 없어서, {d.year}년 보고서 기준으로 예측합니다.
              </p>
            )}
            <div className={`pred ${d.band}`}>
              <b>{d.band ? BAND_LABEL[d.band] : ""}</b>
              {d.held ? (
                <span>
                  {HELD_TEXT}. 판단 경로에서 값이 없는 1분기·계절성 항목을 학습 때 정해진 쪽으로 보내면 결과가 그 값과 상관없이 정해지므로, 예측하지 않고 판단 어려움으로 둡니다.
                </span>
              ) : model?.band_rates && d.band ? (
                <span>
                  롤링 검증(2019~2022)에서 {BAND_LABEL[d.band]} 칸에 든 회사 중 {pct(bandRate(model.band_rates, d.band))}가 실제로 다음 해 매출 증가율이 업종 중앙값보다 높았습니다. 칸은 판단 경로 끝(잎)의 학습 비율로 정합니다: 60% 이상 성장 쪽, 40% 미만 비성장 쪽, 그 사이 판단 어려움.
                </span>
              ) : (
                <span>
                  {caseLine(p)}가 다음 해 매출 증가율이 업종 중앙값보다 높았습니다 (잎의 비율, 사례는 회사·연도 단위). 60% 이상이면 성장 쪽, 40% 미만이면 비성장 쪽, 그 사이는 판단 어려움입니다.
                </span>
              )}
            </div>
            {model && <p className="sig">{sigLine(model)}</p>}

            <h3 className="h3">판단 경로</h3>
            <ol className="path">
              {p.path.map((s, i) => (
                <li key={i}>
                  <span>{s.label}</span>{" "}
                  {s.missing ? (
                    <>
                      <b>값 없음</b> → 학습 때 정해진 쪽({s.left ? "기준 이하" : "기준 초과"})으로
                    </>
                  ) : s.feature === "profit" ? (
                    <b>{featureValue("profit", s.value)}</b>
                  ) : (
                    <>
                      <b>{featureValue(s.feature, s.value)}</b> {s.left ? "≤" : ">"} 기준 {featureValue(s.feature, s.threshold)}
                    </>
                  )}
                </li>
              ))}
              <li className="leaf">
                {d.held
                  ? `→ ${HELD_TEXT} (참고: 이 잎은 학습 데이터에서 ${caseLine(p)}가 성장)`
                  : `→ 잎: 학습 데이터에서 ${caseLine(p)}가 다음 해 업종 중앙값보다 높게 성장${model?.band_rates ? " (학습 데이터 기준이라 실제보다 높거나 낮게 나올 수 있어, 칸 옆에는 롤링 검증의 실제 비율을 보입니다)" : ""}`}
              </li>
            </ol>
          </>
        )}
      </section>

      {row && d.year !== null && (
        <section className="art">
          <h3 className="h3" style={{ marginTop: 0 }}>
            근거 숫자 ({d.year}년 기준, 예측 시점 {date(row.predictAt)})
          </h3>
          <table className="tb">
            <tbody>
              {shown.map((f) => (
                <tr key={f} className={used.has(f) ? "used" : ""}>
                  <td>
                    {ALL_LABELS[f]}
                    {used.has(f) ? <span className="badge">판단 경로에 쓰임</span> : null}
                  </td>
                  <td>{featureValue(f, row.features[f])}</td>
                </tr>
              ))}
              <tr>
                <td>매출액 {d.year} / {d.year - 1}</td>
                <td>
                  {money(yNow?.revenue)} / {money(yPrev?.revenue)}
                </td>
              </tr>
              <tr>
                <td>영업이익 {d.year}</td>
                <td>{money(yNow?.operatingIncome)}</td>
              </tr>
              <tr>
                <td>당기순이익 {d.year}</td>
                <td>{money(yNow?.netIncome)}</td>
              </tr>
              <tr>
                <td>
                  업종 중앙값 매출 증가율 ({row.median.scope === "업종" ? `업종 ${d.industry}, ${row.median.n}곳` : `업종 5곳 미만이라 전체 ${row.median.n}곳`})
                </td>
                <td>{pct(row.median.value)}</td>
              </tr>
            </tbody>
          </table>
          <p className="muted" style={{ marginTop: 8 }}>
            {NUMBERS_NOTE} 최초 제출일 {date(d.filed)}
            {yNow?.rcept_no && !data.mock ? (
              <>
                {" "}
                ·{" "}
                <a href={dartLink(yNow.rcept_no)} target="_blank" rel="noreferrer">
                  최초 제출본
                </a>
              </>
            ) : null}
            {yNow?.rcept_no_api && !data.mock ? (
              <>
                {" "}
                ·{" "}
                <a href={dartLink(yNow.rcept_no_api)} target="_blank" rel="noreferrer">
                  숫자 출처 보고서
                </a>
              </>
            ) : null}
          </p>
        </section>
      )}

      <section className="art">
        <h3 className="h3" style={{ marginTop: 0 }}>
          매출·영업이익 추이
        </h3>
        {trend.length ? (
          <div className="two">
            <div>
              <p className="tag">매출액</p>
              <BarChart label={`${d.name} 매출액 추이`} data={trend.map((y) => ({ x: String(y.year), y: y.revenue }))} format={won} />
            </div>
            <div>
              <p className="tag">영업이익</p>
              <BarChart label={`${d.name} 영업이익 추이`} data={trend.map((y) => ({ x: String(y.year), y: y.operatingIncome }))} format={won} />
            </div>
          </div>
        ) : (
          <p className="muted">재무 숫자가 없습니다.</p>
        )}
        <details className="tv">
          <summary>표로 보기</summary>
          <table className="tb">
            <thead>
              <tr>
                <th>사업연도</th>
                <th>매출액</th>
                <th>영업이익</th>
                <th>당기순이익</th>
                <th>재무제표</th>
                <th>최초 제출일</th>
              </tr>
            </thead>
            <tbody>
              {d.years.map((y) => (
                <tr key={y.year}>
                  <td>{y.year}</td>
                  <td>{money(y.revenue)}</td>
                  <td>{money(y.operatingIncome)}</td>
                  <td>{money(y.netIncome)}</td>
                  <td>{y.fs}</td>
                  <td>
                    {date(y.filed)}
                    {y.filedFrom ? " *" : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {d.years.some((y) => y.filedFrom) && <p className="muted">* 공시검색에서 최초 제출본을 찾지 못해 주요계정 자료의 접수일을 썼습니다 (예측 시점 이전인 경우만).</p>}
        </details>
      </section>

      {d.rows.length > 0 && (
        <section className="art">
          <h3 className="h3" style={{ marginTop: 0 }}>
            업종 중앙값 비교 (매출 증가율)
          </h3>
          {row && (
            <div className="flow" style={{ gridTemplateColumns: "repeat(3,minmax(0,1fr))" }}>
              <div>
                <b>{pct(row.g1)}</b>
                <span>{d.name} {row.year}년</span>
              </div>
              <div>
                <b>{pct(row.median.value)}</b>
                <span>{row.median.scope === "업종" ? "업종 중앙값" : "전체 중앙값(업종 5곳 미만)"}</span>
              </div>
              <div>
                <b>{pp(row.features.rel_g1)}</b>
                <span>차이</span>
              </div>
            </div>
          )}
          <LineChart
            label={`${d.name} 매출 증가율과 업종 중앙값`}
            format={(v) => pct(v, 0)}
            series={[
              { name: "이 회사", points: d.rows.map((r) => ({ x: String(r.year), y: r.g1 })) },
              { name: "업종 중앙값", points: d.rows.map((r) => ({ x: String(r.year), y: r.median.value })) },
            ]}
          />
          <details className="tv">
            <summary>표로 보기</summary>
            <table className="tb">
              <thead>
                <tr>
                  <th>사업연도</th>
                  <th>
                    <i className="key" style={{ background: SERIES[0] }} />이 회사
                  </th>
                  <th>
                    <i className="key" style={{ background: SERIES[1] }} />
                    업종 중앙값
                  </th>
                  <th>중앙값 범위</th>
                  <th>예측 시점</th>
                </tr>
              </thead>
              <tbody>
                {d.rows.map((r) => (
                  <tr key={r.year}>
                    <td>{r.year}</td>
                    <td>{pct(r.g1)}</td>
                    <td>{pct(r.median.value)}</td>
                    <td>
                      {r.median.scope} {r.median.n}곳
                    </td>
                    <td>{date(r.predictAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
          <p className="muted">각 해의 중앙값은 그해 예측 시점({AS_OF_TEXT[data.mode]})까지 사업보고서를 낸 회사로만 계산합니다.</p>
        </section>
      )}

      <section className="art">
        <h3 className="h3" style={{ marginTop: 0 }}>
          모델 시험 성적
        </h3>
        {model ? <MetricsTable model={model} /> : <p className="muted">학습한 모델이 아직 없습니다 (npm run train).</p>}
      </section>
    </div>
  );
}

export default function App() {
  const [data, setData] = useState<GrowthData | null>(null);
  const [err, setErr] = useState("");
  const [view, setView] = useState<View>("search");
  const [open, setOpen] = useState<string | null>(null);
  const [watch, setWatch] = usePersisted<string[]>(KEYS.watch, EMPTY_IDS);
  const toggle = (id: string) => setWatch((w) => (w.includes(id) ? w.filter((x) => x !== id) : [...w, id]));

  useEffect(() => {
    getJson<GrowthData>("/api/growth").then((r) => (r.ok ? setData(r.data) : setErr(r.message)));
  }, []);

  const go = (v: View) => {
    setView(v);
    setOpen(null);
  };
  const titles: Record<View, [string, string]> = {
    search: ["회사 검색", "회사 이름으로 찾아 다음 해 매출 성장 예측과 그 근거를 봅니다."],
    filter: ["예측 결과로 거르기", "성장 쪽이면서 영업이익 흑자인 회사처럼 조건으로 거릅니다."],
    watch: ["관심 회사", "저장한 회사를 모아 봅니다."],
  };

  return (
    <>
      <div className="disc" role="note">
        {DISCLAIMER}
      </div>
      <div className="wrap">
        <nav>
          <span className="logo">매출 성장 가능성</span>
          {(["search", "filter", "watch"] as const).map((v) => (
            <button key={v} type="button" className="nl" aria-current={view === v && !open ? "page" : undefined} onClick={() => go(v)}>
              {v === "watch" ? `관심 회사 ${watch.length}` : titles[v][0]}
            </button>
          ))}
        </nav>
        {data?.mock && (
          <p className="warn" role="status">
            가짜 데이터로 보는 화면입니다. 회사 이름과 숫자는 실제가 아닙니다. 실제 데이터는 npm run build-financials와 npm run train을 마치면 자동으로 바뀝니다.
          </p>
        )}
        {!open && (
          <header className="head">
            <h1 className="serif">{titles[view][0]}</h1>
            <p>{titles[view][1]}</p>
          </header>
        )}
        <main style={open ? { paddingTop: 24 } : undefined}>
          {err && <p className="warn">{err}</p>}
          {!data && !err && <p className="muted">불러오는 중…</p>}
          {data &&
            (open ? (
              <Card id={open} data={data} watch={watch} toggle={toggle} back={() => setOpen(null)} />
            ) : view === "search" ? (
              <SearchView data={data} open={setOpen} watch={watch} toggle={toggle} />
            ) : view === "filter" ? (
              <FilterView data={data} open={setOpen} watch={watch} toggle={toggle} />
            ) : (
              <WatchView data={data} open={setOpen} watch={watch} toggle={toggle} />
            ))}
        </main>
        <footer>
          <p style={{ margin: "0 0 6px", color: "var(--ink)" }}>{DISCLAIMER}</p>
          <p style={{ margin: "0 0 6px" }}>
            {NUMBERS_NOTE}{" "}
            {data?.mode === "q1"
              ? "예측 시점은 모든 회사 공통으로 다음 해 1분기 보고서 법정 제출 기한의 다음 날이며, 그때까지 최초 제출된 사업보고서·분기보고서(전년 3분기 포함)만 씁니다. 1분기·계절성 값이 없어 결측 방향으로 판단되는 회사는 예측하지 않고 판단 어려움으로 둡니다."
              : "예측 시점은 모든 회사 공통으로 다음 해 4월 1일과 사업보고서 법정 제출 기한 중 늦은 날이며, 그때까지 제출한 사업보고서만 씁니다."}{" "}
            화면의 세 칸(성장 쪽·판단 어려움·비성장 쪽)은 잎 비율 60%·40%로 나눈 것이고, 시험 성적은 50% 기준입니다. 주가 예측이나 매수·매도 추천이 아닙니다.
          </p>
          <p style={{ margin: 0 }}>후보 풀은 지금 상장된 회사라서 그동안 상장폐지된 회사는 학습에 빠져 있습니다 (생존 편향).</p>
        </footer>
      </div>
    </>
  );
}
