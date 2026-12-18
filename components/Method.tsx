"use client";
// /method "어떻게 만들었나요" (12/18 화면 정리). 카드에 있던 모델 시험 성적 영역 전체를 옮겼다.
// 롤링 검증·잎·McNemar·신뢰구간·정밀도·재현율·B안·특징 묶음 같은 말은 이 페이지에서만 쓴다.
import Link from "next/link";
import { useEffect, useState } from "react";
import { getJson } from "@/lib/client-api";
import { ALL_LABELS } from "@/lib/features";
import type { Compared, GrowthData, ModelInfo } from "@/lib/growth";
import type { Metrics } from "@/lib/tree";
import { DISCLAIMER, NUMBERS_NOTE, pct, pp, pText } from "./fmt";

/** 모델 설명: "B+1분기+전부−업종 흐름" → "B안 바탕 · 특징 묶음 1분기+전부−업종 흐름" */
const planText = (plan: string) => {
  const i = plan.indexOf("+");
  return i < 0 ? `${plan}안` : `${plan.slice(0, i)}안 바탕 · 특징 묶음 ${plan.slice(i + 1)}`;
};
const TEST_USE = "시험 연도(2023~2024)는 개발 중 5번 사용(5번째: 매출 계정 수정 후 재평가, 설정 변경 없음), 사후 비교 1번";
// 매출 계정 수정 진단 숫자 (개발기록.md 12/18 "자료 수정 후 재평가" 절, 롤링 검증 2019~2022에서 행 종류별로 나눔)
// 변동성 정규화 특징 실험 (ml/experiment_vol.py, 롤링 검증만, 개발기록.md 12/18)
const VOL = { ref: 0.7267, best: 0.7401, bestYears: 2, unclearRows: 541, unclearCur: 0.5896, unclearRule: 0.6266, unclearBest: 0.6673 };
const FIX = { annual: 67, q1: 225, newlyExcluded: "삼성카드·한화손해보험·현대차증권·한국투자금융지주·메리츠금융지주", sameRows: 1706, sameBefore: 0.75, sameAfter: 0.725, rollConfMin: -0.066, rollConfMax: 0.031, rollConfMean: -0.012 };
const SURVIVOR = "현재 상장사만으로 학습·평가(생존 편향)";

/** 성적 줄: "연간만 54.9%* → 1분기 71.3% → 1분기+추가 특징(…) 71.7%" (*는 조건이 다름) */
const historyText = (m: ModelInfo) => (m.history || []).map((h) => `${h.name} ${pct(h.accuracy)}${h.note ? "*" : ""}`).join(" → ");
const historyNotes = (m: ModelInfo) => (m.history || []).filter((h) => h.note).map((h) => `* ${h.name}: ${h.note}`);

function MetricsTable({ model, compared }: { model: ModelInfo; compared: Compared[] }) {
  const rows: [string, Metrics][] = [["1분기+추가 특징 모델 (지금 화면 예측)", model.test], ...compared.map((c) => [c.name, c.test] as [string, Metrics])];
  return (
    <>
      {model.history && <p className="sig">{historyText(model)}</p>}
      {historyNotes(model).map((n) => (
        <p className="muted" key={n} style={{ marginTop: 0 }}>
          {n}
        </p>
      ))}
      <table className="tb">
        <thead>
          <tr>
            <th>시험 {model.test_years.join("~")} ({model.test.n.toLocaleString()}행)</th>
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
      {model.revision && (
        <>
          <h3 className="h3">매출 계정 수정 전후 (12/18)</h3>
          <p>
            카카오처럼 &ldquo;영업수익&rdquo; 등에 매출 표준 코드가 아닌 코드를 붙인 회사는 DART 주요계정 API가 매출 행을 빼고 줘서, 그 해 매출이 비어 있었습니다. 이런 회사·연도만 전체 재무제표를 다시 받아 손익계산서에서
            매출 이름(영업수익, 매출액, 매출, 수익(매출액) 등)에 맞는 첫 줄을 매출로 채웠습니다(사업보고서 {FIX.annual}건, 1분기 {FIX.q1}건). 금융업(업종 64~66) 중 매출 행이 없는 해가 하나라도 있는 회사는 제외했습니다(새로 제외:{" "}
            {FIX.newlyExcluded}). 그다음 모델 설정은 바꾸지 않고 같은 방식으로 다시 학습했습니다.
          </p>
          <table className="tb">
            <thead>
              <tr>
                <th>같은 설정</th>
                <th>수정 전</th>
                <th>수정 후</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>롤링 검증 2019~2022 평균</td>
                <td>{pct(model.revision.rolling_before)}</td>
                <td>{pct(model.revision.rolling_after)}</td>
              </tr>
              <tr>
                <td>시험 2023~2024</td>
                <td>
                  {pct(model.revision.test_before)} ({model.revision.n_before.toLocaleString()}행)
                </td>
                <td>
                  {pct(model.revision.test_after)} ({model.revision.n_after.toLocaleString()}행)
                </td>
              </tr>
            </tbody>
          </table>
          <p className="muted" style={{ marginTop: 8 }}>
            롤링 검증에서 자료가 전혀 바뀌지 않은 {FIX.sameRows.toLocaleString()}행만 봐도 {pct(FIX.sameBefore)}에서 {pct(FIX.sameAfter)}로 떨어졌습니다. 자료가 조금 바뀌자 트리의 갈림 기준이 달라진 것이므로, 수정 전
            롤링 값에는 104가지 설정 중 1등을 고를 때의 운이 섞여 있었다고 봅니다. 시험 성적이 오른 것도 자료가 바뀐 결과라 모델이 나아졌다는 뜻으로 보지 않습니다. 시험 세트는 이 재평가로 5번째 사용했습니다(설정
            변경 없음).
          </p>
        </>
      )}
      <p className="muted">
        {planText(model.plan)} · 깊이 {model.depth} · 학습 {model.train_years[0]}~{model.train_years[model.train_years.length - 1]} · 롤링 검증 {model.valid_years.join(", ")}에서 고름 · {TEST_USE}.
        화면 예측도 이 성적을 낸 같은 모델입니다. 특징: {model.features.map((f) => ALL_LABELS[f]).join(", ")}
      </p>
    </>
  );
}

function Bands({ model }: { model: ModelInfo }) {
  return (
    <>
      <p>
        판단 경로 끝(잎)에 모인 학습 데이터 중 다음 해 매출 증가율이 업종 중앙값보다 높았던 비율로 세 칸을 나눕니다: 60% 이상 &ldquo;더 늘 가능성이 높음&rdquo;(성장 쪽), 40% 미만 &ldquo;덜 늘 가능성이 높음&rdquo;(비성장 쪽), 그
        사이 &ldquo;업종과 비슷하게 움직임&rdquo;(판단 어려움). 시험 성적(정확도)은 50% 기준입니다.
      </p>
      <p>
        잎의 비율은 학습 데이터 기준이라 실제보다 높거나 낮게 나올 수 있어, 카드에는 롤링 검증(2019~2022)에서 그 칸에 든 회사가 실제로 업종보다 더 늘었던 비율을 &ldquo;10곳 중 약 N곳&rdquo;으로 보입니다:{" "}
        {model.band_rates
          ? Object.entries(model.band_rates)
              .map(([k, v]) => `${k} ${v.rows.toLocaleString()}행 중 ${pct(v.actual_growth_rate)}`)
              .join(" · ")
          : "없음"}
        . 비성장 쪽은 반대로 &ldquo;실제로 덜 늘었던 비율&rdquo;(100%에서 뺀 값)을 보입니다.
      </p>
      <p>
        1분기·계절성 값이 없어 판단 경로가 결측 방향으로 가면 결과가 그 값과 상관없이 정해지므로, 예측하지 않고 판단 어려움 칸에 둡니다(카드에는 &ldquo;판단하기 어려워요&rdquo;와 &ldquo;1분기 자료가 부족해 판단하지 않았어요&rdquo;).
      </p>
      {model.bands_actual && (
        <p className="muted">
          시험 세트의 세 칸별 행과 실제 성장 비율: {Object.entries(model.bands_actual).map(([k, v]) => `${k} ${v.rows}행(실제 성장 ${pct(v.actual_growth_rate)})`).join(" · ")}.
          {model.held_test_rows !== null ? ` 판단 어려움에는 1분기·계절성 값이 없어 예측하지 않은 ${model.held_test_rows}행이 들어 있습니다.` : ""}
        </p>
      )}
      {model.confident && (
        <p className="muted">
          확신 칸(성장 쪽+비성장 쪽) 정확도 {pct(model.confident.model_accuracy)} (같은 범위 단순 규칙 {pct(model.confident.rule_accuracy)}, 차이 95% 신뢰구간 {pp(model.confident.bootstrap_ci95.low)}~
          {pp(model.confident.bootstrap_ci95.high)}) — 시험 후 사후 비교입니다. 롤링 검증에서는 해마다 {pp(FIX.rollConfMin)}~{pp(FIX.rollConfMax)}(평균 {pp(FIX.rollConfMean)})로, 단순 규칙보다 낫다고 보기 어렵습니다.
        </p>
      )}
    </>
  );
}

export default function Method() {
  const [data, setData] = useState<GrowthData | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    getJson<GrowthData>("/api/growth").then((r) => (r.ok ? setData(r.data) : setErr(r.message)));
  }, []);
  const m = data?.model ?? null;
  const rule = m?.compared?.find((c) => c.name.startsWith("1분기 단순 규칙"));

  return (
    <>
      <div className="disc" role="note">
        {DISCLAIMER}
      </div>
      <div className="wrap">
        <nav>
          <span className="logo">매출 성장 가능성</span>
          <Link className="nl" href="/">
            ← 회사 찾기로
          </Link>
        </nav>
        <header className="head">
          <h1 className="serif">어떻게 만들었나요</h1>
          <p>예측 방법, 시험 성적, 한계를 모두 적었습니다.</p>
        </header>
        <main className="stack">
          {err && <p className="warn">{err}</p>}
          {!data && !err && <p className="muted">불러오는 중…</p>}

          <section className="art">
            <h2 className="h3" style={{ marginTop: 0 }}>
              짧게 요약하면
            </h2>
            <ol className="path">
              <li>DART 사업보고서와 1분기 보고서 숫자로, 그해 연간 매출 증가율이 같은 업종 회사들의 중앙값보다 높을지 예측해요.</li>
              <li>
                2018~2022년 자료로 만든 3단계 판단 나무이고, 만들 때 쓰지 않은 2023~2024년 {m ? m.test.n.toLocaleString() : "…"}건에서 {m ? pct(m.test.accuracy) : "…"}를 맞혔어요.
              </li>
              <li>
                &ldquo;1분기 매출이 업종보다 더 늘었으면 성장&rdquo;이라는 단순 규칙({rule ? pct(rule.test.accuracy) : "…"})과 차이는 통계적으로 의미 있지 않고, 지금 상장된 회사만으로 만들어 실제보다 좋게 나올 수 있어요.
              </li>
            </ol>
          </section>

          <section className="art">
            <h2 className="h3" style={{ marginTop: 0 }}>
              무엇을 예측하나요
            </h2>
            <p>
              대상: 유가증권시장 상장사. 예측: 그해(t+1년) 연간 매출 증가율이 같은 업종(업종 코드 앞 2자리) 회사들의 중앙값보다 높은지. 업종 회사가 5곳 미만이면 전체 상장사 중앙값과 비교합니다. 이익이나 주가
              전망이 아닙니다.
            </p>
            <p>
              예측 시점은 모든 회사 공통으로 그해 1분기 보고서 법정 제출 기한의 다음 날이며, 그때까지 최초 제출된 사업보고서·1분기 보고서·전년 3분기 보고서의 숫자만 씁니다. {NUMBERS_NOTE}
            </p>
            <p>
              카드의 &ldquo;업종 비교&rdquo; 회사 목록은 그 예측 시점의 업종 1분기 중앙값 계산에 실제로 들어간 회사이고, &ldquo;작년 1분기가 평소보다 낮음&rdquo; 주의는 작년 1분기 매출이 그 전 2년 1분기 평균보다 20% 이상
              낮을 때 붙입니다.
            </p>
          </section>

          <section className="art">
            <h2 className="h3" style={{ marginTop: 0 }}>
              &ldquo;다섯 가지로 본 이 회사&rdquo;는 예측이 아니에요
            </h2>
            <p>
              카드의 다섯 축은 예측 모델과 상관없이, 예측 시점(그해 1분기 보고서 기한 다음 날)까지 나온 숫자로 같은 업종(업종 코드 앞 2자리) 회사들 사이의 <b>지금 순위</b>를 보여 줍니다. 미래를 말하지 않고,
              예측 결론을 바꾸지도 않습니다.
            </p>
            <ul className="path">
              <li>매출 출발: 올해 1분기 매출 증가율(작년 1분기 대비).</li>
              <li>매출 흐름: 직전 4분기 매출 증가율과 작년 연간 매출 증가율의 평균(하나만 있으면 그 값).</li>
              <li>수익성: 올해 1분기 영업이익률.</li>
              <li>수익성 변화: 올해 1분기 영업이익률 − 작년 1분기 영업이익률.</li>
              <li>재무 안정성: 1분기 말 부채비율(부채/자본), 낮을수록 위. 자본이 0 이하면 자료 없음.</li>
            </ul>
            <p>
              순위는 같은 예측 시점·같은 업종에서 값이 있는 회사끼리 매기고(같은 값은 같은 순위), 위에서부터 3분의 1씩 상·중·하로 나눕니다. 업종에 값 있는 회사가 5곳 미만이면 전체 상장사 기준 백분위로 보이고 그렇다고
              적습니다. 성장 쪽인데 수익성(1분기 영업이익률)이 하위이면 한 줄로 엇갈림을 알려 줍니다.
            </p>
          </section>

          {m && (
            <section className="art">
              <h2 className="h3" style={{ marginTop: 0 }}>
                세 칸과 &ldquo;10곳 중 약 N곳&rdquo;
              </h2>
              <Bands model={m} />
            </section>
          )}

          <section className="art">
            <h2 className="h3" style={{ marginTop: 0 }}>
              모델 시험 성적
            </h2>
            {m?.compared ? <MetricsTable model={m} compared={m.compared} /> : data && <p className="muted">시험 성적 파일(data/model/model-eval-q1x.json)이 없습니다.</p>}
          </section>

          <section className="art">
            <h2 className="h3" style={{ marginTop: 0 }}>
              시도했으나 채택 기준 미달: 변동성으로 나눈 특징 (12/18)
            </h2>
            <p>
              1분기 매출 증가율의 업종 대비 차이(그리고 계절성 보정 연간 추정치의 업종 대비 차이)를 회사의 과거 증가율 표준편차나 같은 업종 회사들의 사분위 범위로 나눈 특징 넷을, 지금 모델과 단순 규칙에 더해 롤링
              검증(2019~2022)으로만 비교했습니다(10가지). 채택 기준은 미리 정했습니다: 단순 규칙과 지금 모델 중 높은 쪽({pct(VOL.ref)}, 단순 규칙)보다 롤링 평균이 2%p 이상 높고 네 해 모두 높을 것.
            </p>
            <p className="muted">
              가장 높은 조합은 지금 모델 + 넷 모두 {pct(VOL.best)}({pp(VOL.best - VOL.ref)}, 네 해 중 {VOL.bestYears}해만 높음)로 기준에 못 미쳐 쓰지 않았고, 시험 세트는 쓰지 않았습니다.
              판단 어려움 칸(롤링 {VOL.unclearRows}행)에서는 지금 모델 {pct(VOL.unclearCur)}, 단순 규칙 {pct(VOL.unclearRule)}, 가장 나은 조합(지금 모델 + 업종 사분위 범위로 나눈 계절성 보정 특징) {pct(VOL.unclearBest)}로 조금 올랐지만, 전체 기준을 넘지 못했습니다.
            </p>
            <p className="muted">
              회사 변동성 기준(vol_rel)은 효과가 없었고, 업종 흩어짐 기준(est_disp_rel)이 +1.2%p·4해 중 3해로 가장 유망했다. 10개 후보 중 최고값이라 2026년 연간 실적 공개 후 새 시험으로 확인할 후보로 남긴다.
            </p>
          </section>

          <section className="art">
            <h2 className="h3" style={{ marginTop: 0 }}>
              한계
            </h2>
            <ul className="path">
              <li>{SURVIVOR}: 후보 풀이 지금 상장된 회사라서 그동안 상장폐지된 회사는 학습·평가·업종 중앙값에서 빠져 있습니다.</li>
              <li>{TEST_USE}. 같은 시험 연도를 여러 번 보면 성적이 실제보다 좋게 나올 수 있어, 다음 개선은 2025년 실적이 공개된 뒤 새 시험으로만 확인합니다.</li>
              <li>
                판단 어려움 칸(롤링 검증 {VOL.unclearRows}행)에서는 지금 모델의 정확도({pct(VOL.unclearCur)})가 1분기 단순 규칙({pct(VOL.unclearRule)})보다 낮습니다. 이 칸의 회사는 업종과 비슷하다는 뜻으로만
                봐 주세요.
              </li>
              <li>1분기 매출 증가율만 보는 단순 규칙과의 차이는 통계적으로 유의하지 않고, 매출 계정 수정 후 롤링 검증에서는 오히려 단순 규칙이 조금 높습니다. 이 모델의 몫은 주로 계절성 보정입니다.</li>
              <li>라벨·연간 증가율은 연결/별도 기준이 같은지 보지 않습니다(기준이 바뀐 해가 라벨 쌍의 약 2.6%).</li>
              <li>업종 코드 2자리 64에는 지주회사와 금융사가 섞여 있고, 작은 업종은 업종 중앙값이 흔들리기 쉽습니다.</li>
              <li>숫자는 정정 반영 숫자라, 정정으로 바뀐 경우 최초 제출 시점에는 몰랐던 숫자일 수 있습니다.</li>
              <li>다음 해 증가율이 업종 중앙값과 5%p 이내인 경우가 많아(검증 행의 약 34%), 지금 정보로는 정확도가 약 {m?.rolling_mean ? Math.round(m.rolling_mean * 100) : "…"}%(롤링 검증)에서 멈춥니다.</li>
            </ul>
          </section>
          <p className="muted">
            <Link href="/">← 회사 찾기로</Link> · {DISCLAIMER}
          </p>
        </main>
      </div>
    </>
  );
}
