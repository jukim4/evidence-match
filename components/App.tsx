"use client";
// 회사 검색 → 회사 카드, 예측 결과로 거르기, 관심 회사 저장(localStorage). 모든 화면에 유의사항.
// 12/18 화면 정리 (사용자 결정): 카드 첫 화면은 결론·과거 비율·뜻·기준 시점·주의만. 이유는 판단 경로에 쓰인 숫자로 쉬운 문장,
// 업종 비교는 1분기 업종 중앙값에 실제로 들어간 회사, 모든 숫자는 접어 둔다. 예측 방법·시험 성적·한계는 앱이 아니라 docs/method.md에 있다 (12/18 /method 페이지 삭제).
// 이 화면에서는 롤링 검증·잎·McNemar·신뢰구간·정밀도·재현율·B안·특징 묶음·판단 경로 기준값을 쓰지 않는다.
import { useEffect, useMemo, useState } from "react";
import { AXES, AXIS_MEANING, axisLine, LEVEL_TEXT, mismatchLine, rankSummary, rankText, type AxisKey, type CompanyAxes } from "@/lib/axes";
import { accuracyLine, BAND_TEXT, basisLine, scheduleLine, shortBasisLine, cautionTexts, conclusion, firstFact, HELD_SHORT, MEANING, pastLine, questions } from "@/lib/card-text";
import { getJson } from "@/lib/client-api";
import { ALL_LABELS, type AnyFeature } from "@/lib/features";
import { industryName } from "@/lib/format";
import type { BandActual, Detail, GrowthData, Signal, Summary } from "@/lib/growth";
import { searchByName } from "@/lib/search";
import { EMPTY_IDS, KEYS, usePersisted } from "@/lib/store";
import { BAND_LABEL, type Band } from "@/lib/tree";
import { LineChart } from "./charts";
import { dartLink, date, DISCLAIMER, money, NUMBERS_NOTE, pct, pp, signed } from "./fmt";

type View = "search" | "filter" | "watch";
type Fold = "path" | "prev" | "peers" | "all";

/** 근거 숫자 표기 (비율끼리의 차이는 %p) */
function featureValue(f: AnyFeature, v: number | null | undefined): string {
  if (v === null || v === undefined) return "없음";
  if (f === "profit") return v >= 0.5 ? "흑자" : "적자";
  if (f === "margin_chg" || f === "accel" || f === "ind_q1_med_chg" || f === "rel_g1" || f === "q1_rel" || f === "est_rel") return pp(v);
  return pct(v);
}

/** 그 칸에서 실제로 업종보다 더 늘었던 비율 (과거 자료) */
const bandRate = (rates: BandActual | null | undefined, band: Band) => rates?.[BAND_LABEL[band] as keyof BandActual]?.actual_growth_rate ?? null;

function PredBadge({ s }: { s: Summary }) {
  if (s.status !== "ok" || !s.band) return <span className="badge">예측 안 함</span>;
  return <span className={`badge ${s.band}`}>{s.held ? HELD_SHORT : BAND_TEXT[s.band]}</span>;
}

function Star({ id, watch, toggle }: { id: string; watch: string[]; toggle: (id: string) => void }) {
  const on = watch.includes(id);
  return (
    <button type="button" className="star" aria-pressed={on} aria-label={on ? "관심 회사에서 빼기" : "관심 회사에 저장"} title={on ? "관심 회사에서 빼기" : "관심 회사에 저장"} onClick={() => toggle(id)}>
      {on ? "★" : "☆"}
    </button>
  );
}

function CompanyList({ items, open, watch, toggle }: { items: Summary[]; open: (id: string) => void; watch: string[]; toggle: (id: string) => void }) {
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
          <PredBadge s={s} />
          <Star id={s.companyId} watch={watch} toggle={toggle} />
        </div>
      ))}
    </div>
  );
}

// ───── 화면 ─────
/** 홈 목록 한 줄: 회사명·업종, 1분기 매출 증가율과 업종 중앙값, 수익성 축. 누르면 카드 */
/** 홈 표 (12/18): 회사 · 1분기 매출 · 업종 · 업종과 차이(배지만 초록/빨강). 고른 5곳을 보이는 차이 순으로 정렬, 좁은 화면에서는 업종 칸 숨김 */
function SignalTable({ items, open, dir }: { items: Signal[]; open: (id: string) => void; dir: "up" | "down" }) {
  if (!items.length) return <p className="empty">해당하는 회사가 없습니다.</p>;
  const diff = (s: Signal) => (s.q1_g !== null && s.ind_q1_med !== null ? s.q1_g - s.ind_q1_med : null);
  const sorted = [...items].sort((a, b) => ((diff(b) ?? -Infinity) - (diff(a) ?? -Infinity)) * (dir === "up" ? 1 : -1));
  return (
    <table className="sig">
      <thead>
        <tr>
          <th>회사</th>
          <th className="num">1분기 매출</th>
          <th className="num ind">업종</th>
          <th className="num">업종과 차이</th>
        </tr>
      </thead>
      <tbody>
        {sorted.map((s) => {
          const d = diff(s);
          return (
            <tr key={s.companyId}>
              <td>
                <button type="button" className="lk nm" onClick={() => open(s.companyId)}>
                  {s.name}
                </button>
              </td>
              <td className="num">{signed(s.q1_g)}</td>
              <td className="num ind">{signed(s.ind_q1_med)}</td>
              <td className="num">{d === null ? "–" : <span className={`dif ${d >= 0 ? "pos" : "neg"}`}>{`${d > 0 ? "+" : d < 0 ? "−" : ""}${Math.abs(d * 100).toFixed(1)}%p`}</span>}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function HomeView({ data, open, watch, toggle }: { data: GrowthData; open: (id: string) => void; watch: string[]; toggle: (id: string) => void }) {
  const [q, setQ] = useState("");
  const hits = useMemo(() => searchByName(data.companies, q), [data.companies, q]);
  return (
    <>
      <SearchBox data={data} q={q} setQ={setQ} hits={hits} open={open} watch={watch} toggle={toggle} />
      {!q.trim() && (
        <section className="art" style={{ marginTop: 16 }}>
          <h2 className="h3" style={{ marginTop: 0 }}>올해 매출이 업종보다 많이 늘 것 같은 회사</h2>
          {data.basis && <p className="basis">{shortBasisLine(data.basis.year)}</p>}
          <SignalTable items={data.signals.up} open={open} dir="up" />
          <p className="muted" style={{ margin: "8px 0 0", fontSize: 13 }}>
            작년 적자, 숫자가 크게 바뀐 회사 등은 뺐어요
          </p>
        </section>
      )}
      {!q.trim() && (
        <section className="art" style={{ marginTop: 16 }}>
          <h2 className="h3" style={{ marginTop: 0 }}>올해 매출이 업종보다 적게 늘 것 같은 회사</h2>
          {data.basis && <p className="basis">{shortBasisLine(data.basis.year)}</p>}
          <SignalTable items={data.signals.down} open={open} dir="down" />
          <p className="muted" style={{ margin: "8px 0 0", fontSize: 13 }}>
            작년 적자, 숫자가 크게 바뀐 회사 등은 뺐어요
          </p>
        </section>
      )}
    </>
  );
}

function SearchBox({ data, q, setQ, hits, open, watch, toggle }: { data: GrowthData; q: string; setQ: (q: string) => void; hits: Summary[]; open: (id: string) => void; watch: string[]; toggle: (id: string) => void }) {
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
          <CompanyList items={hits.slice(0, 50)} open={open} watch={watch} toggle={toggle} />
        </>
      )}
      {!q.trim() && <p className="muted" style={{ marginTop: 12, marginBottom: 0 }}>회사 이름 일부를 입력하면 바로 찾습니다.</p>}
    </section>
  );
}

/** "다섯 가지로 본 이 회사": 예측 시점 같은 업종 안 현재 순위 (예측 아님) */
function FiveAxes({ ax, band, held }: { ax: CompanyAxes; band: Band; held: boolean }) {
  const mis = mismatchLine(band, held, ax.axes);
  return (
    <div style={{ marginTop: 24 }}>
      <h3 className="h3">같은 업종 안에서 이 회사는</h3>
      {mis && <p className="caution" style={{ margin: "0 0 10px" }}>{mis}</p>}
      <ul className="axes">
        {ax.axes.map((a) => (
          <li key={a.key}>
            <div className="axh">
              <b>{a.name}</b>
              <span className="muted">{rankText(a)}</span>
              <span className={`lv ${a.level ? { 상: "hi", 중: "mid", 하: "lo" }[a.level] : "na"}`}>{a.level ? LEVEL_TEXT[a.level] : "자료 없음"}</span>
            </div>
            <details className="axd">
              <summary>자세히</summary>
              <p>{axisLine(a.key, ax.parts)}</p>
              <p className="muted">{AXIS_MEANING[a.key]}</p>
            </details>
          </li>
        ))}
      </ul>
      <p className="muted" style={{ margin: "8px 0 0", fontSize: 13 }}>
        예측이 아니라 {ax.year + 1}년 1분기 보고서 기준 지금 순위예요. 같은 업종 회사들을 3등분해 상위·중간·하위로 나눴어요.
      </p>
    </div>
  );
}

function FilterView({ data, open, watch, toggle }: { data: GrowthData; open: (id: string) => void; watch: string[]; toggle: (id: string) => void }) {
  const [pred, setPred] = useState<"all" | Band>("up");
  const [op, setOp] = useState(true);
  const [net, setNet] = useState(false);
  const [top, setTop] = useState<AxisKey[]>([]); // 다섯 축 중 "상"이어야 하는 것
  const predicted = data.companies.filter((s) => s.status === "ok");
  const items = predicted
    .filter((s) => pred === "all" || s.band === pred)
    .filter((s) => !op || s.operatingProfit === true)
    .filter((s) => !net || s.netProfit === true)
    .filter((s) => top.every((k) => s.axes?.[k] === "상"))
    .sort((a, b) => (b.ratio ?? 0) - (a.ratio ?? 0) || a.name.localeCompare(b.name, "ko"));
  return (
    <section className="art">
      <div className="chips" role="group" aria-label="예측 결과">
        {(
          [
            ["up", BAND_TEXT.up],
            ["unclear", `${BAND_TEXT.unclear} (1분기 자료 부족으로 판단 안 함 포함)`],
            ["down", BAND_TEXT.down],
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
      <div className="chips" role="group" aria-label="다섯 가지 축" style={{ marginTop: 8 }}>
        {AXES.map((a) => (
          <button
            key={a.key}
            type="button"
            className="chip"
            aria-pressed={top.includes(a.key)}
            onClick={() => setTop((t) => (t.includes(a.key) ? t.filter((x) => x !== a.key) : [...t, a.key]))}
          >
            {a.chip}
          </button>
        ))}
      </div>
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>
        &ldquo;상위&rdquo;는 같은 업종 회사 중 위쪽 3분의 1이에요(빚 부담은 빚이 적은 쪽, 업종 회사가 5곳 미만이면 전체 상장사 기준). 예측이 아니라 지금 순위예요.
      </p>
      <p className="muted" style={{ margin: "12px 0 4px" }}>
        {items.length}곳 · 예측한 회사 {predicted.length}곳 중 (예측하지 않은 {data.companies.length - predicted.length}곳은 빠짐) · 업종보다 더 늘 가능성이 높은 순
      </p>
      {items.length ? <CompanyList items={items.slice(0, 100)} open={open} watch={watch} toggle={toggle} /> : <p className="empty">조건에 맞는 회사가 없습니다.</p>}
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
      {items.length ? <CompanyList items={items} open={open} watch={watch} toggle={toggle} /> : <p className="empty">저장한 회사가 없습니다. 회사 옆 ☆를 누르면 이 브라우저에 저장됩니다.</p>}
      {gone > 0 && <p className="muted">저장했지만 지금 데이터에 없는 회사 {gone}곳은 보이지 않습니다.</p>}
      <p className="muted" style={{ marginTop: 12 }}>관심 회사는 이 브라우저(localStorage)에만 저장되고 서버로 보내지 않습니다.</p>
    </section>
  );
}

/** 접은 "모든 숫자 보기"의 출처별 묶음 */
const GROUPS: { key: "annual" | "q1" | "q3" | "season"; features: AnyFeature[] }[] = [
  { key: "annual", features: ["g1", "g1_prev", "g3", "margin", "margin_chg", "profit", "rel_g1"] },
  { key: "q1", features: ["q1_g", "q1_rel", "q1_margin", "q1_oi_g", "asset_g", "debt_ratio", "accel", "ind_q1_med", "ind_q1_med_chg"] },
  { key: "q3", features: ["q4_g"] },
  { key: "season", features: ["q1_share", "est_rel"] },
];
const SHOW_PEERS = 5;

function Src({ label, rcept_no, filed }: { label: string; rcept_no: string | null | undefined; filed?: string | null }) {
  return (
    <span className="muted">
      {filed ? ` 최초 제출 ${date(filed)}` : ""}
      {rcept_no ? (
        <>
          {" "}
          ·{" "}
          <a href={dartLink(rcept_no)} target="_blank" rel="noreferrer">
            {label}
          </a>
        </>
      ) : null}
    </span>
  );
}

function Card({ id, data, watch, toggle, back, open }: { id: string; data: GrowthData; watch: string[]; toggle: (id: string) => void; back: () => void; open: (id: string) => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [err, setErr] = useState("");
  const [fold, setFold] = useState<Fold | null>(null);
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
  const card = d.card;
  const ok = d.status === "ok" && !!p && d.year !== null && !!row && !!d.band;
  const next = (d.year ?? 0) + 1;
  const used = new Set(p?.path.map((s) => s.feature) || []);
  const q1Now = card?.q1.years.find((y) => y.year === next);
  const groupTitle = { annual: `${d.year}년 사업보고서`, q1: `${next}년 1분기 보고서`, q3: `${d.year}년 3분기 보고서`, season: "과거 계절 패턴 (최근 3년 1분기 비중)" };

  const cautions = card ? cautionTexts(d.band!, d.held, card.cautions) : [];
  const current = d.latestYear === null || d.year === d.latestYear;
  const facts = ok ? [firstFact(p!.path[0]), pastLine(d.band!, d.held, bandRate(model?.band_rates, d.band!))].filter((x): x is string => !!x) : [];
  const ranks = d.fiveAxes ? rankSummary(d.fiveAxes.axes) : null;
  const FOLDS: [Fold, string][] = [
    ["path", "판단 과정"],
    ["prev", "작년과 비교"],
    ["peers", "같은 업종 회사"],
    ["all", "모든 숫자"],
  ];

  return (
    <div className="stack">
      <section className="art">
        {head}
        <div className="co">
          <div>
            <h2 className="serif">{d.name}</h2>
            <p className="muted" style={{ margin: 0 }}>
              {industryName(d.induty_code) || "업종 이름 없음"}
            </p>
          </div>
          <Star id={d.companyId} watch={watch} toggle={toggle} />
        </div>

        {!ok ? (
          <p className="warn" role="status">
            {d.reason}
          </p>
        ) : (
          <>
            <p className={`verdict ${d.band}`}>
              <b>{conclusion(d.band!, next, d.held, current)}</b>
            </p>
            <p className="basis">{shortBasisLine(next)}</p>
            <ul className="facts">
              {facts.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
            {cautions[0] && <p className="caution">{cautions[0]}</p>}
            {ranks && <p className="ranks">{ranks}</p>}
            <div className="folds" role="group" aria-label="자세히 보기">
              {FOLDS.map(([k, t]) => (
                <button key={k} type="button" className="fold" aria-expanded={fold === k} onClick={() => setFold(fold === k ? null : k)}>
                  {fold === k ? "▾" : "▸"} {t}
                </button>
              ))}
            </div>
          </>
        )}
      </section>

      {ok && fold === "path" && (
        <section className="art">
          <ol className="qa">
            {questions(p!.path).map((x, i) => (
              <li key={i}>
                <span>{x.q}</span>
                <span className="ans">→ {x.a}</span>
              </li>
            ))}
          </ol>
        </section>
      )}

      {ok && fold === "prev" && card && (
        <section className="art">
          <p className="tag" style={{ marginTop: 0 }}>
            최근 3년 1분기 매출 ({card.q1.div} 기준)
          </p>
          <table className="tb">
            <thead>
              <tr>
                {card.q1.years.slice(1).map((y) => (
                  <th key={y.year}>{y.year}년 1분기</th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr>
                {card.q1.years.slice(1).map((y) => (
                  <td key={y.year}>{money(y.revenue)}</td>
                ))}
              </tr>
            </tbody>
          </table>
          <p className="muted" style={{ marginTop: 8, fontSize: 14 }}>
            최근 3년 같은 분기 매출이에요. 작년이 유난히 낮았다면 올해 증가율이 크게 보일 수 있어요.
          </p>
        </section>
      )}

      {ok && fold === "peers" && card && (
        <section className="art">
          <p style={{ margin: "0 0 16px" }}>
            {next}년 1분기 매출 증가율(1년 전 같은 때보다): 이 회사 <b>{signed(row!.features.q1_g)}</b> · {card.peers.scope === "업종" ? "업종" : "전체 상장사"} 중앙값 <b>{signed(card.peers.median)}</b>
          </p>
          <p className="tag" style={{ marginBottom: 4 }}>
            연도별 연간 매출 증가율
          </p>
          {d.chart && d.chart.company.some((v) => v !== null) && (
            <LineChart
              label={`${d.name} 연간 매출 증가율과 업종 중앙값`}
              format={(v) => pct(v, 0)}
              series={[
                { name: "이 회사", points: d.chart.years.map((y, i) => ({ x: String(y), y: d.chart!.company[i] })) },
                { name: row!.median.scope === "업종" ? "업종 중앙값" : "전체 중앙값", points: d.chart.years.map((y, i) => ({ x: String(y), y: d.chart!.median[i] })) },
              ]}
            />
          )}
          {d.chart?.lines.map((t) => (
            <p key={t} className="gapline">
              {t}
            </p>
          ))}
          <p className="muted" style={{ marginTop: 4 }}>
            사업보고서 기준 연간 매출 증가율 (선 끝이 {d.year}년). 업종 중앙값은 업종 코드 앞 2자리 기준입니다.
          </p>
          {card.peers.scope === "전체" ? (
            <p className="muted">같은 업종 회사가 적어 전체 상장사 중앙값과 비교했어요.</p>
          ) : (
            <>
              <p className="tag" style={{ marginTop: 16 }}>
                같은 업종 {card.peers.n}곳 (매출 큰 순, {next}년 1분기 매출 증가율)
              </p>
              <PeerList peers={card.peers.list.slice(0, SHOW_PEERS)} me={d.companyId} open={open} />
              {card.peers.list.length > SHOW_PEERS && (
                <details className="tv">
                  <summary>외 {card.peers.list.length - SHOW_PEERS}곳</summary>
                  <PeerList peers={card.peers.list.slice(SHOW_PEERS)} me={d.companyId} open={open} />
                </details>
              )}
            </>
          )}
          {d.fiveAxes && <FiveAxes ax={d.fiveAxes} band={d.band!} held={d.held} />}
        </section>
      )}

      {fold === "all" && row && d.year !== null && (
        <section className="art all">
          {cautions.length > 1 && (
            <>
              <p className="tag" style={{ marginTop: 0 }}>
                다른 주의
              </p>
              {cautions.slice(1).map((t) => (
                <p className="caution" key={t}>
                  {t}
                </p>
              ))}
            </>
          )}
          <p className="muted" style={{ marginTop: cautions.length > 1 ? 12 : 0 }}>
            {basisLine(next, row.predictAt)} · {scheduleLine(next)}. {MEANING}
            {!current && d.latestYear !== null ? ` ${d.latestYear}년 사업보고서가 ${d.latestYear + 1}년 1분기 기한까지 나오지 않아 1년 전 기준의 예측이에요.` : ""}
          </p>
            {GROUPS.map((g) => (
              <div key={g.key} style={{ marginTop: 16 }}>
                <p className="tag" style={{ marginBottom: 4 }}>
                  {groupTitle[g.key]}
                  {g.key === "annual" && <Src label="원문" rcept_no={yNow?.rcept_no || yNow?.rcept_no_api} filed={d.filed} />}
                  {g.key === "q1" && <Src label="원문" rcept_no={q1Now?.rcept_no} filed={q1Now?.filed} />}
                  {g.key === "q3" && <Src label="원문" rcept_no={card?.q3?.rcept_no} filed={card?.q3?.filed} />}
                </p>
                <table className="tb">
                  <tbody>
                    {g.features.map((f) => (
                      <tr key={f} className={used.has(f) ? "used" : ""}>
                        <td>
                          {ALL_LABELS[f]}
                          {used.has(f) ? <span className="badge">이유에 쓰임</span> : null}
                        </td>
                        <td>{featureValue(f, row.features[f])}</td>
                      </tr>
                    ))}
                    {g.key === "annual" && (
                      <>
                        <tr>
                          <td>
                            매출액 {d.year} / {(d.year ?? 0) - 1}
                          </td>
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
                          <td>업종 중앙값 매출 증가율 ({row.median.scope === "업종" ? `업종 ${d.industry}, ${row.median.n}곳` : `업종 5곳 미만이라 전체 ${row.median.n}곳`})</td>
                          <td>{pct(row.median.value)}</td>
                        </tr>
                      </>
                    )}
                  </tbody>
                </table>
              </div>
            ))}
            <p className="tag" style={{ margin: "16px 0 4px" }}>
              연도별 사업보고서 숫자
            </p>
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
                      {y.rcept_no ? (
                        <a href={dartLink(y.rcept_no)} target="_blank" rel="noreferrer">
                          {date(y.filed)}
                        </a>
                      ) : (
                        date(y.filed)
                      )}
                      {y.filedFrom ? " *" : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {d.years.some((y) => y.filedFrom) && <p className="muted">* 공시검색에서 최초 제출본을 찾지 못해 주요계정 자료의 접수일을 썼습니다 (예측 시점 이전인 경우만).</p>}
            <p className="muted" style={{ marginTop: 8 }}>
              {NUMBERS_NOTE} 1분기 표는 {card?.q1.div ?? "연결"} 기준이고, 예측 시점({row ? date(row.predictAt) : "없음"}) 전까지 제출된 숫자만 씁니다.
            </p>
                  </section>
      )}
    </div>
  );
}

function PeerList({ peers, me, open }: { peers: { companyId: string; name: string; q1g: number }[]; me: string; open: (id: string) => void }) {
  return (
    <ul className="peers">
      {peers.map((x) => (
        <li key={x.companyId}>
          {x.companyId === me ? (
            <b>{x.name} (이 회사)</b>
          ) : (
            <button type="button" className="lk" onClick={() => open(x.companyId)}>
              {x.name}
            </button>
          )}
          <span>{signed(x.q1g)}</span>
        </li>
      ))}
    </ul>
  );
}

export default function App() {
  const [data, setData] = useState<GrowthData | null>(null);
  const [err, setErr] = useState("");
  const [view, setView] = useState<View>("search");
  const [open, setOpen] = useState<string | null>(null);
  const [watch, setWatch] = usePersisted<string[]>(KEYS.watch, EMPTY_IDS);
  const toggle = (id: string) => setWatch((w) => (w.includes(id) ? w.filter((x) => x !== id) : [...w, id]));
  const openCard = (id: string) => {
    setOpen(id);
    window.scrollTo({ top: 0 });
  };

  useEffect(() => {
    getJson<GrowthData>("/api/growth").then((r) => (r.ok ? setData(r.data) : setErr(r.message)));
  }, []);

  const go = (v: View) => {
    setView(v);
    setOpen(null);
  };
  const titles: Record<View, [string, string]> = {
    search: ["회사 검색", "회사 이름으로 찾아, 올해 연간 매출이 같은 업종보다 더 늘지 예측과 그 이유를 봅니다."],
    filter: ["예측 결과로 거르기", "업종보다 더 늘 가능성이 높으면서 영업이익 흑자인 회사처럼 조건으로 거릅니다."],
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
              {v === "watch" ? `관심 회사 ${watch.length}` : v === "search" ? "홈" : titles[v][0]}
            </button>
          ))}
        </nav>
        {!open && view !== "search" && (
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
              <Card key={open} id={open} data={data} watch={watch} toggle={toggle} back={() => setOpen(null)} open={openCard} />
            ) : view === "search" ? (
              <HomeView data={data} open={openCard} watch={watch} toggle={toggle} />
            ) : view === "filter" ? (
              <FilterView data={data} open={openCard} watch={watch} toggle={toggle} />
            ) : (
              <WatchView data={data} open={openCard} watch={watch} toggle={toggle} />
            ))}
        </main>
        {/* 카드·홈 바닥 (12/18 사용자 결정: 두 줄만) */}
        <footer>
          <p style={{ margin: 0 }}>{data?.model ? accuracyLine(data.model.test.accuracy) : DISCLAIMER}</p>
        </footer>
      </div>
    </>
  );
}
