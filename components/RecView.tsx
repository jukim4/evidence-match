"use client";
// 추천 화면: 조건(구분·지역·업종)에 맞는 회사를 전부 보여 준다.
// 위쪽: AI로 분석한 회사 (맞는 점 개수 → 일치도 순), 아래쪽: 분석 전 회사 (관련도 순, 분석하기 버튼, 하루 한도)
import { useState } from "react";
import type { ListItem } from "@/lib/company-view";
import { analyzeManual, computeCompany, hasProfile, manualLeft, type FilterType, type Step } from "@/lib/flow";
import { companyLine, inRegions } from "@/lib/format";
import { inIndustries } from "@/lib/industry";
import { fitRatio, rank } from "@/lib/judge";
import { EMPTY_OBJ, EMPTY_PROFILE, KEYS, MANUAL_DAILY_MAX, usePersisted, type CompanyRecord, type LastRec, type Quota } from "@/lib/store";
import { COMPANY_TYPES } from "@/lib/types";
import ProgressBar, { single } from "./ProgressBar";

const TYPES: FilterType[] = ["전체", ...COMPANY_TYPES];
const PAGE = 20;
const same = (a?: string[], b?: string[]) => (a ?? []).join(",") === (b ?? []).join(",");

export default function RecView(props: {
  filter: FilterType;
  setFilter: (f: FilterType) => void;
  busy: Step | null;
  message: string;
  onRun: (t: FilterType) => void;
  onOpen: (id: string) => void;
  onProfile: () => void;
}) {
  const [p] = usePersisted(KEYS.profile, EMPTY_PROFILE);
  const [records] = usePersisted<Record<string, CompanyRecord>>(KEYS.companies, EMPTY_OBJ as Record<string, CompanyRecord>);
  const [last] = usePersisted<LastRec>(KEYS.lastRec, null);
  const [quota] = usePersisted<Quota | null>(KEYS.quota, null);
  // 캐시가 바뀌면 다시 그린다
  usePersisted(KEYS.dirCache, EMPTY_OBJ);
  usePersisted(KEYS.reasonCache, EMPTY_OBJ);
  const [shown, setShown] = useState(PAGE);
  const [work, setWork] = useState<Step | null>(null);
  const [note, setNote] = useState("");

  const ready = hasProfile(p);
  const regions = p.regions ?? [];
  const industries = p.industries ?? [];
  const left = manualLeft(quota);
  const busy = !!props.busy || !!work;
  const stale = !!last && !!p.confirmed && last.tagHash !== p.confirmed.hash;
  const condChanged = !!last && (!same(last.regions, regions) || !same(last.industries, industries));

  const fits = (x: { type: string; region?: ListItem["region"]; induty_code?: string }) =>
    (props.filter === "전체" || x.type === props.filter) && inRegions(x.region, regions) && inIndustries(x.induty_code, industries);
  const analyzedRec = (id: string) => {
    const r = records[id];
    return r && p.confirmed && r.tagHash === p.confirmed.hash ? r : undefined;
  };

  // 목록: 지난 추천의 전체 목록(없으면 예전 방식대로 분석한 회사만)
  const items: ListItem[] =
    last?.items ??
    (last?.ids ?? [])
      .map((id) => records[id])
      .filter((r): r is CompanyRecord => !!r)
      .map((r) => ({ companyId: r.view.companyId, name: r.view.name, type: r.view.type, region: r.view.region, scale: r.view.scale, induty_code: r.view.corp?.induty_code || "", score: r.view.score }));
  const visible = ready && last && !stale ? items.filter(fits) : [];
  const analyzed = rank(
    visible
      .map((x) => analyzedRec(x.companyId))
      .filter((r): r is CompanyRecord => !!r)
      .map((rec) => ({ rec, a: computeCompany(p, rec)! }))
      .filter((x) => x.a)
      .map((x) => ({ ...x, result: x.a.result })),
  );
  const todo = visible.filter((x) => !analyzedRec(x.companyId));

  async function analyzeOne(id: string) {
    setNote("");
    setWork(single("분석 준비 중"));
    const r = await analyzeManual(p, `/api/dart/company?id=${id}`, "pool", setWork);
    setWork(null);
    if (!r.ok) {
      setNote(r.message);
      return;
    }
    if (r.message) setNote(r.message);
    else if (r.companyId) props.onOpen(r.companyId);
  }

  const cond = `희망 지역: ${regions.length ? regions.join(", ") : "전국"} · 희망 업종: ${industries.length ? industries.join(", ") : "전체"}`;

  return (
    <section>
      <div className="head">
        <h1 className="serif">추천 회사</h1>
        <button className="pill" type="button" onClick={props.onProfile}>
          직무·근거·조건 바꾸기
        </button>
        <p>
          {ready && p.confirmed
            ? `희망 직무: ${p.confirmed.job.slice(0, 60)}${p.confirmed.job.length > 60 ? "…" : ""} · ${cond} · 태그 ${p.confirmed.tags.length - p.disabled.length}개 · 근거 ${p.saved?.picks.length ?? 0}개`
            : ""}
        </p>
      </div>
      <div className="art">
        <div className="chips" aria-label="대상">
          {TYPES.map((t) => (
            <button key={t} className="chip" type="button" aria-pressed={t === props.filter} onClick={() => props.setFilter(t)}>
              {t}
            </button>
          ))}
          <button className="pill sm fill" type="button" style={{ marginLeft: "auto" }} disabled={!ready || busy} onClick={() => props.onRun(props.filter)}>
            이 조건으로 추천 받기
          </button>
        </div>
        <p className="muted" style={{ margin: "10px 0 0" }}>
          직접 분석: 오늘 {MANUAL_DAILY_MAX - left}/{MANUAL_DAILY_MAX}곳 사용
          {left === 0 ? " · 오늘 한도를 다 썼습니다. 이미 분석한 회사는 계속 볼 수 있습니다." : ` · ${left}곳 더 분석할 수 있습니다.`}
        </p>
        <ProgressBar step={props.busy || work} />
        {props.message && <p className="warn">{props.message}</p>}
        {note && <p className="warn">{note}</p>}
        {ready && !stale && condChanged && (
          <p className="warn">희망 지역·업종이 바뀌었습니다. 아래 목록은 지난 추천 중 지금 조건에 드는 회사만 보여 줍니다. 이 조건으로 추천 받기를 다시 눌러 주세요.</p>
        )}
        {!ready ? (
          <div className="empty">
            먼저 희망 직무와 근거를 저장하세요.
            <br />
            <br />
            <button className="pill fill" type="button" onClick={props.onProfile}>
              내 프로필로
            </button>
          </div>
        ) : stale ? (
          <div className="empty">태그 목록이 바뀌었습니다. 추천 받기를 다시 눌러 주세요.</div>
        ) : !last ? (
          <div className="empty">추천 받기를 누르면 조건에 맞는 회사를 모두 보여 주고, 관련도가 높은 위쪽 회사부터 분석합니다.</div>
        ) : !visible.length ? (
          <div className="empty">이 대상·조건에 해당하는 회사가 없습니다. 조건을 바꿔 추천 받기를 눌러 보세요.</div>
        ) : (
          <>
            {analyzed.map((x, i) => {
              const r = x.result;
              const pct = r.total ? Math.round(fitRatio(r) * 100) : 0;
              const failed = Object.keys(x.rec.failed).length;
              return (
                <button className="rank" type="button" key={x.rec.view.companyId} onClick={() => props.onOpen(x.rec.view.companyId)}>
                  <span className="no">{i + 1}</span>
                  <span>
                    <b style={{ fontWeight: 500 }}>{x.rec.view.name}</b>
                    {r.low && <span className="badge">직무 수요 근거 적음</span>}
                    {failed > 0 && <span className="badge">분석 실패</span>}
                    {x.a.pending.length > 0 && <span className="badge">이유 확인 전</span>}
                    <br />
                    <span className="muted">
                      {companyLine(x.rec.view)} · 맞는 점 {r.fit.length} · 부족 {r.gap.length} · 직접 근거 {r.direct}
                    </span>
                  </span>
                  <span className="bar">
                    <i style={{ width: `${pct}%` }} />
                  </span>
                  <span className="score">
                    {r.fit.length} / {r.total}
                  </span>
                  <span className="muted">›</span>
                </button>
              );
            })}
            {todo.length > 0 && (
              <p className="tag" style={{ margin: "20px 0 4px" }}>
                분석 전 {todo.length}곳 · 관련도 순 (태그 단어가 보고서에 나오는 정도, AI 판단 아님)
              </p>
            )}
            {todo.slice(0, shown).map((x) => (
              <div className="rank todo" key={x.companyId}>
                <span className="no">·</span>
                <span>
                  <b style={{ fontWeight: 500 }}>{x.name}</b>
                  <span className="badge">분석 전</span>
                  <br />
                  <span className="muted">
                    {companyLine({ type: x.type, region: x.region, scale: x.scale, corp: { induty_code: x.induty_code } })} · 관련도 {x.score}
                  </span>
                </span>
                <span className="bar" />
                <button className="pill sm" type="button" disabled={busy || left === 0} onClick={() => analyzeOne(x.companyId)}>
                  분석하기
                </button>
                <span />
              </div>
            ))}
            {todo.length > shown && (
              <div style={{ textAlign: "center", marginTop: 12 }}>
                <button className="pill sm" type="button" onClick={() => setShown(shown + PAGE)}>
                  더 보기 ({todo.length - shown}곳 남음)
                </button>
              </div>
            )}
          </>
        )}
        <p className="muted" style={{ margin: "12px 0 0" }}>
          분석은 사업보고서에서 태그마다 &ldquo;이 회사에 그 역량이 필요하다는 근거&rdquo;(직접·간접)를 찾습니다. 맞는 점 = 수요 근거와 내 근거가 모두 있는 태그, 부족한 점 = 수요 근거는 있는데 내 근거가 없는 태그입니다.
          순위: 맞는 점 개수 → 직접 근거 태그 수 → 일치도(맞는 점 ÷ (맞는 점 + 부족한 점 + 연결 약함)) 순이고, 수요 근거가 있는 태그가 3개 미만이면 &ldquo;직무 수요 근거 적음&rdquo;으로 맨 아래에 둡니다.
          사업보고서에는 채용 계획이 없으므로 실제 채용 여부는 공고로 확인해야 합니다.
          분석 전 회사는 관련도 순이며, 분석하기를 누르면 같은 기준으로 맞는 점과 부족한 점을 봅니다 (하루 {MANUAL_DAILY_MAX}곳까지).
          {last && ` 조건(${last.type}, ${last.regions?.length ? last.regions.join("·") : "전국"}, ${last.industries?.length ? last.industries.join("·") : "업종 전체"})에 맞는 ${last.poolSize}곳 중 위쪽 ${last.ids.length}곳은 추천 받기 때 자동으로 분석했습니다.`}
        </p>
      </div>
    </section>
  );
}
