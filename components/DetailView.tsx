"use client";
import { useEffect, useRef, useState } from "react";
import { computeCompany, ensureOverview, FAIL_LABEL, fetchReasons, hasProfile, type Step } from "@/lib/flow";
import { OVERVIEW_KEYS, OVERVIEW_LABEL, type Overview } from "@/lib/overview";
import { gapText, reasonKey } from "@/lib/judge";
import { EMPTY_OBJ, EMPTY_PROFILE, getReason, KEYS, overviewKey, reasonCacheKey, usePersisted, type CompanyRecord } from "@/lib/store";
import type { Evidence, Sentence } from "@/lib/types";
import { industryName, won } from "@/lib/format";
import { regionLabel } from "@/lib/region";
import ProgressBar, { single } from "./ProgressBar";

/** 인용 단어 강조: 원문을 바꾸지 않고 위치만 표시 */
function Marked({ text, words }: { text: string; words: string[] }) {
  const ws = words.filter(Boolean);
  if (!ws.length) return <>{text}</>;
  const parts: React.ReactNode[] = [];
  let i = 0;
  while (i < text.length) {
    let best = -1;
    let len = 0;
    for (const w of ws) {
      const k = text.indexOf(w, i);
      if (k !== -1 && (best === -1 || k < best || (k === best && w.length > len))) {
        best = k;
        len = w.length;
      }
    }
    if (best === -1) {
      parts.push(text.slice(i));
      break;
    }
    if (best > i) parts.push(text.slice(i, best));
    parts.push(<mark key={best}>{text.slice(best, best + len)}</mark>);
    i = best + len;
  }
  return <>{parts}</>;
}

const where = (s: Sentence) => (s.page ? `${s.page}쪽 · ${s.section}` : s.section);

function Mine({ e, words }: { e: Evidence; words: string[] }) {
  if (e.kind === "코드")
    return (
      <>
        <span className="id">{e.id}</span>
        <pre>
          <Marked text={e.code} words={words} />
        </pre>
      </>
    );
  return (
    <>
      <span className="id">
        {e.id}
        {e.kind === "자기소개서" ? " · 자기소개서" : ""}
      </span>
      <q>
        <Marked text={e.text} words={words} />
      </q>
    </>
  );
}

export default function DetailView({ companyId, onBack, onProfile }: { companyId: string; onBack: () => void; onProfile: () => void }) {
  const [p] = usePersisted(KEYS.profile, EMPTY_PROFILE);
  const [records] = usePersisted<Record<string, CompanyRecord>>(KEYS.companies, EMPTY_OBJ as Record<string, CompanyRecord>);
  usePersisted(KEYS.dirCache, EMPTY_OBJ);
  usePersisted(KEYS.reasonCache, EMPTY_OBJ);
  const [checks, setChecks] = usePersisted<Record<string, boolean>>(KEYS.checks, EMPTY_OBJ as Record<string, boolean>);
  const [busy, setBusy] = useState<Step | null>(null);
  const [note, setNote] = useState("");
  const [modal, setModal] = useState(false);
  const running = useRef(false);
  const [overviews] = usePersisted<Record<string, Overview>>(KEYS.overview, EMPTY_OBJ as Record<string, Overview>);
  const [ovNote, setOvNote] = useState("");
  const [ovStep, setOvStep] = useState<Step | null>(null);

  const rec = records[companyId];
  const ready = hasProfile(p);
  const a = rec && ready ? computeCompany(p, rec) : null;
  const pendingKey = a ? a.pending.map(reasonKey).join(",") : "";

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // 맞는 점 후보마다 프롬프트 3. 이유가 하나씩 캐시될 때마다 다시 그려지지만, 실행 중에는 새로 시작하지 않는다.
  useEffect(() => {
    if (!rec || !a || !a.pending.length || running.current) return;
    running.current = true;
    (async () => {
      setBusy(single("이유 확인 준비 중"));
      const msg = await fetchReasons(p, rec, a.pending, (m) => {
        if (mounted.current) setBusy(m);
      });
      running.current = false;
      if (!mounted.current) return;
      setBusy(null);
      setNote(msg);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companyId, pendingKey]);

  // 회사 사업 정리 (프롬프트 4): 처음 열 때 한 번 받아 저장한다. 맞는 점 이유 확인과 따로 돈다.
  const ovKey = rec ? overviewKey(rec.view.companyId, rec.view.source.rcept_no) : "";
  const hasOverview = !!overviews[ovKey];
  useEffect(() => {
    if (!rec || !ready || hasOverview) return;
    let alive = true;
    (async () => {
      setOvStep(single("회사 사업 정리 중 (AI 1번)"));
      const msg = await ensureOverview(rec);
      if (!alive) return;
      setOvStep(null);
      setOvNote(msg);
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ovKey, ready]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setModal(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const back = (
    <div style={{ padding: "28px 0 16px" }}>
      <button className="lk" type="button" onClick={onBack}>
        ← 목록으로
      </button>
    </div>
  );
  if (!ready)
    return (
      <section>
        {back}
        <div className="art empty">
          먼저 내 프로필을 등록하세요.
          <br />
          <br />
          <button className="pill fill" type="button" onClick={onProfile}>
            내 프로필로
          </button>
        </div>
      </section>
    );
  if (!rec || !a)
    return (
      <section>
        {back}
        <div className="art empty">분석한 회사 정보가 없습니다. 추천 받기나 회사 검색을 다시 해 주세요.</div>
      </section>
    );

  const v = rec.view;
  const r = a.result;
  const failedEntries = Object.entries(a.failed);
  const allFailed = a.analyzedChunks === 0;
  const checkKey = (sid: string, eid: string) => `${v.companyId}|${sid}|${eid}`;
  const sentCount = a.sent.length;
  const byId = new Map(a.sent.map((s) => [s.id, s]));
  const needTags = a.picked - a.skipped; // 지금 계산에 쓰는 태그 중 수요 근거가 있는 태그 수

  return (
    <section>
      {back}
      <div className="art">
        <div className="co">
          <div>
            <h2 className="serif">{v.name}</h2>
            <span className="muted">
              {v.type}
              {v.corp?.induty_code ? ` · ${industryName(v.corp.induty_code) || "업종"}(${v.corp.induty_code})` : ""}
            </span>
            <dl className="facts">
              <dt>위치</dt>
              <dd>
                {regionLabel(v.region) || "확인 안 됨"}
                {v.corp?.adres ? <span className="muted"> ({v.corp.adres}, DART 기업개황 본사 주소)</span> : null}
              </dd>
              <dt>구분 근거</dt>
              <dd>{v.typeBasis || "이전 버전에서 저장된 결과라 근거가 없습니다. 다시 분석하면 표시됩니다."}</dd>
              <dt>규모</dt>
              <dd>
                {v.scale ? (
                  <>
                    {[
                      v.scale.revenue !== undefined ? `매출 ${won(v.scale.revenue)}원` : "",
                      v.scale.operatingIncome !== undefined ? `영업이익 ${won(v.scale.operatingIncome)}원` : "",
                      v.scale.assets !== undefined ? `자산 ${won(v.scale.assets)}원` : "",
                      v.scale.employees !== undefined ? `직원 ${v.scale.employees.toLocaleString()}명` : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    <span className="muted">
                      {" "}
                      ({v.scale.year} 사업연도{v.scale.fs ? `, ${v.scale.fs}재무제표` : ""}, DART 주요계정·직원 현황)
                    </span>
                  </>
                ) : (
                  "DART 주요계정·직원 현황에서 찾지 못함"
                )}
              </dd>
            </dl>
            <div className="src">
              출처: {v.source.report_nm} · 접수번호 {v.source.rcept_no} ·{" "}
              <a href={v.source.url} target="_blank" rel="noreferrer">
                DART 원문 보기
              </a>
              {v.corp?.hm_url ? ` · 홈페이지 ${v.corp.hm_url}` : ""}
            </div>
          </div>
          <div style={{ textAlign: "right" }}>
            <div className="score" style={{ fontSize: 26 }}>
              {r.fit.length} / {r.total}
            </div>
            <button className="lk" type="button" onClick={() => setModal(true)}>
              분석한 문장 보기
            </button>
          </div>
        </div>

        <div className="flow">
          <div>
            <b>{v.stats.sentences.toLocaleString()}</b>
            <span>전처리 후 문장</span>
          </div>
          <div>
            <b>{v.stats.dropped.toLocaleString()}</b>
            <span>제거한 조각</span>
          </div>
          <div>
            <b>{sentCount.toLocaleString()}</b>
            <span>
              AI에 보낸 문장{a.analyzedChunks ? (a.mode === "rag" ? " (태그별 검색)" : "") : " (분석 전)"}
            </span>
          </div>
          <div>
            <b>
              {needTags} / {needTags + a.noNeed.length}
            </b>
            <span>수요 근거가 있는 태그</span>
          </div>
          <div>
            <b>{a.outOfScope}</b>
            <span>직무 밖으로 센 문장</span>
          </div>
        </div>

        {failedEntries.length > 0 && (
          <div className="warn">
            {allFailed ? "이 회사는 분석하지 못했습니다. 아래 결과는 판정이 아닙니다. 사유:" : "일부 분석 실패:"}
            {failedEntries.map(([, why]) => ` ${FAIL_LABEL[why] || why}`).join(",")}
          </div>
        )}
        {allFailed && failedEntries.length === 0 && (
          <div className="warn">지금 태그 목록으로는 아직 분석하지 않은 회사입니다. 추천 받기나 회사 검색을 다시 해 주세요.</div>
        )}
        <ProgressBar step={busy} />
        {note && <p className="warn">{note}</p>}
        {!allFailed && r.low && (
          <div className="notice">
            <span>수요 근거가 있는 태그가 3개 미만이라, 이 회사는 사업보고서로 볼 때 희망 직무 수요 근거가 적은 것으로 봅니다.</span>
          </div>
        )}
        {a.skipped > 0 && <p className="muted">지운 태그의 수요 근거 {a.skipped}개는 계산에서 뺐습니다.</p>}
        <p className="muted">
          아래 결과는 사업보고서로 본 &ldquo;이 직무가 필요한 사업 근거&rdquo;입니다. 사업보고서에는 채용 계획이 나오지 않으므로, 지금 실제로 채용 중인지는 회사 채용 공고로 확인하세요.
        </p>

        <div className="ov" style={{ margin: "0 0 20px" }}>
          <p className="tag">회사 한눈에 보기 · 사업보고서 원문 문장 (프롬프트 4가 번호만 고름)</p>
          {overviews[ovKey] ? (
            <>
              {OVERVIEW_KEYS.map((k) => (
                <div key={k}>
                  <h3>{OVERVIEW_LABEL[k]}</h3>
                  {overviews[ovKey][k].length ? (
                    <ul>
                      {overviews[ovKey][k].map((s) => (
                        <li key={s.id}>
                          {s.text} <span className="muted">({s.id} · {where(s)})</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="muted" style={{ margin: 0 }}>
                      보고서에서 해당하는 문장을 찾지 못했습니다.
                    </p>
                  )}
                </div>
              ))}
              <p className="muted" style={{ margin: "10px 0 0" }}>
                보고서 문장 {overviews[ovKey].total}개 중 {overviews[ovKey].sent}개를 보내 골랐습니다
                {overviews[ovKey].dropped ? ` · 목록에 없거나 겹친 번호 ${overviews[ovKey].dropped}개는 버렸습니다` : ""}.
              </p>
            </>
          ) : ovStep ? (
            <ProgressBar step={ovStep} />
          ) : (
            <p className="muted">{ovNote || "사업 정리를 불러오지 못했습니다."}</p>
          )}
        </div>
        <p className="muted" style={{ margin: "0 0 12px" }}>
          부족한 점은 역량이 없다는 뜻이 아니라, 제출한 자료에서 근거를 찾지 못했다는 뜻입니다.
        </p>

        {!allFailed && r.total === 0 && a.picked === 0 && (
          <div className="notice">
            <span>이 회사 보고서에서는 희망 직무 태그의 수요 근거를 찾지 못했습니다. 위의 회사 한눈에 보기로 어떤 사업을 하는 회사인지 확인할 수 있습니다.</span>
          </div>
        )}
        <p className="tag">맞는 점 {r.fit.length}</p>
        {r.fit.length ? (
          r.fit.map((m) => {
            const k = checkKey(m.sentence.id, m.evidence.id);
            const cached = getReason(reasonCacheKey(p.confirmed!.hash, p.saved!.version, v.companyId, reasonKey(m)));
            return (
              <div className="match" key={`${k}|${m.direction.tag}`}>
                <span className="badge" style={{ margin: 0 }}>
                  {m.direction.tag}
                </span>{" "}
                <span className="muted">수요 근거: {m.direction.type}</span>
                <div className="pair">
                  <div className="side">
                    <span className="id">
                      {m.sentence.id} · {where(m.sentence)}
                    </span>
                    <q>{m.sentence.text}</q>
                    <span className="ok">번호 확인 (보고서 원문)</span>
                  </div>
                  <div className="side">
                    <Mine e={m.evidence} words={m.pick.quote_words} />
                    <span className="ok">인용 단어 {m.pick.quote_words.length}개 원문 일치</span>
                  </div>
                </div>
                <p className="why">
                  {m.reason ||
                    (cached && "failed" in cached ? (
                      <span className="muted">이유를 받지 못했습니다 (AI 응답 형식 오류).</span>
                    ) : (
                      <span className="muted">이유 확인 전 (프롬프트 3)</span>
                    ))}
                </p>
                <label className="check">
                  <input type="checkbox" checked={!!checks[k]} onChange={(e) => setChecks((c) => ({ ...c, [k]: e.target.checked }))} />
                  본인 확인: 이 연결이 실제로 타당합니다
                </label>
              </div>
            );
          })
        ) : (
          <p className="muted">근거가 확인된 맞는 점이 없습니다.</p>
        )}

        {r.gap.length > 0 && (
          <div className="gap">
            <h3>부족한 점 {r.gap.length}</h3>
            <ul style={{ paddingLeft: 18, margin: 0 }}>
              {r.gap.map((g) => (
                <li key={g.direction.tag}>
                  {gapText(g.direction.tag, g.sentence, g.direction.type)}
                  <br />
                  <span style={{ fontSize: 14 }}>
                    {g.sentence.id} “{g.sentence.text}”
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {a.noNeed.length > 0 && (
          <p className="muted" style={{ marginTop: 16 }}>
            이 회사 보고서에서 수요 근거를 찾지 못한 태그 {a.noNeed.length}개 (계산에서 뺌): {a.noNeed.join(", ")}
          </p>
        )}

        {r.cut.length > 0 && (
          <div className="cut">
            <span className="no-ok">제외된 매칭 {r.cut.length}</span>
            {r.cut.map((c, i) => (
              <div key={i} style={{ marginTop: 6 }}>
                <span className="id">{c.what}</span> · {c.why}
              </div>
            ))}
          </div>
        )}
      </div>

      {modal && (
        <div className="mask on" role="dialog" aria-modal="true" onClick={(e) => e.target === e.currentTarget && setModal(false)}>
          <div className="modal">
            <p className="tag">
              {v.name} · {v.source.report_nm}
            </p>
            {a.mode === "rag" && a.retrieved ? (
              <>
                <p className="muted">
                  코드가 태그마다 의미가 가까운 문장 덩어리 3개를 임베딩으로 찾아 프롬프트 1(v5)에 보냈고, AI는 그 문장이 수요 근거인지만 판단했습니다. 숫자는 유사도(코사인)입니다. 강조된 줄이 수요 근거로 고른 문장입니다.
                </p>
                {a.retrieved.map((g) => (
                  <div key={g.tag}>
                    <p className="tag" style={{ marginTop: 16 }}>
                      {g.tag}
                    </p>
                    {g.hits.map((h, hi) => (
                      <div key={hi}>
                        <span className="muted">유사도 {h.score}</span>
                        {h.ids.map((id) => {
                          const s = byId.get(id);
                          return s ? (
                            <div className={`sl${a.pickedIds.has(s.id) ? " hl" : ""}`} key={id}>
                              <span className="id">{s.id}</span>
                              <span>
                                <span className="muted">[{where(s)}]</span> {s.text}
                              </span>
                            </div>
                          ) : null;
                        })}
                      </div>
                    ))}
                  </div>
                ))}
              </>
            ) : (
            <>
            <p className="muted">
              전처리로 번호를 붙인 원문 문장 중 프롬프트 1에 보낸 문장입니다 (직무 수요가 드러나는 항목 먼저, 2만 자까지). 강조된 줄이 태그 수요 근거로 고른 문장입니다.
            </p>
            {v.chunks.map((ch) => (
              <div key={ch.index}>
                <p className="tag" style={{ marginTop: 16 }}>
                  보낸 문장 {ch.sentences.length}개 (관련도 {ch.score})
                </p>
                {ch.sentences.map((s) => (
                  <div className={`sl${a.pickedIds.has(s.id) ? " hl" : ""}`} key={s.id}>
                    <span className="id">{s.id}</span>
                    <span>
                      <span className="muted">[{where(s)}]</span> {s.text}
                    </span>
                  </div>
                ))}
              </div>
            ))}
            </>
            )}
            <div style={{ textAlign: "right", marginTop: 16 }}>
              <button className="pill" type="button" onClick={() => setModal(false)}>
                닫기
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
