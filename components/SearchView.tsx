"use client";
import { useState } from "react";
import { getJson } from "@/lib/client-api";
import type { Corp } from "@/lib/dart";
import { analyzeManual, hasProfile, manualLeft, type Step } from "@/lib/flow";
import { EMPTY_PROFILE, KEYS, MANUAL_DAILY_MAX, usePersisted, type Quota } from "@/lib/store";
import { companyLine } from "@/lib/format";
import type { CompanyScale, CompanyType, Region } from "@/lib/types";
import ProgressBar, { single } from "./ProgressBar";

type PoolItem = { companyId: string; name: string; type: CompanyType; region?: Region | null; scale?: CompanyScale; induty_code: string; report_nm: string };
type SearchData = { source: "pool"; items: PoolItem[] } | { source: "dart"; items: Corp[] };

export default function SearchView({ onOpen, onProfile }: { onOpen: (id: string) => void; onProfile: () => void }) {
  const [p] = usePersisted(KEYS.profile, EMPTY_PROFILE);
  const [q, setQ] = useState("");
  const [res, setRes] = useState<SearchData | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState<Step | null>(null);
  const [quota] = usePersisted<Quota | null>(KEYS.quota, null);
  const left = manualLeft(quota);
  const ready = hasProfile(p);

  async function search(e: React.FormEvent) {
    e.preventDefault();
    const name = q.trim();
    setRes(null);
    setMsg("");
    if (!name) {
      setMsg("회사 이름을 입력하세요.");
      return;
    }
    setBusy(single("검색 중"));
    const r = await getJson<SearchData>(`/api/companies/search?q=${encodeURIComponent(name)}`);
    setBusy(null);
    if (!r.ok) setMsg(r.message);
    else setRes(r.data);
  }

  async function analyze(url: string, origin: "pool" | "search") {
    if (!ready) {
      setMsg("먼저 내 프로필을 등록하세요 (저장하고 근거 고르기).");
      return;
    }
    setMsg("");
    setBusy(single("분석 준비 중"));
    const r = await analyzeManual(p, url, origin, setBusy);
    setBusy(null);
    if (!r.ok) {
      setMsg(r.message); // 빈 결과를 성공처럼 보이지 않게 안내만 한다
      return;
    }
    if (r.message) setMsg(r.message);
    if (r.companyId) onOpen(r.companyId);
  }

  return (
    <section>
      <div className="head">
        <h1 className="serif">회사 검색</h1>
        <p>후보 풀에 없는 회사는 DART에서 최신 정기보고서를 바로 가져와 같은 기준으로 분석합니다.</p>
        <p className="muted">
          직접 분석: 오늘 {MANUAL_DAILY_MAX - left}/{MANUAL_DAILY_MAX}곳 사용 (추천 목록의 분석하기와 함께 셉니다. 이미 분석한 회사를 다시 여는 것은 세지 않습니다)
        </p>
      </div>
      <div className="art">
        <form className="composer" onSubmit={search}>
          <input aria-label="회사 이름" placeholder="회사 이름 (예: 셀트리온, 한국전력공사)" autoComplete="off" value={q} maxLength={40} onChange={(e) => setQ(e.target.value)} />
          <button className="send" type="submit" aria-label="검색" disabled={!!busy}>
            →
          </button>
        </form>
        {!ready && (
          <p className="muted" style={{ margin: "12px 0 0" }}>
            분석하려면 먼저{" "}
            <button className="lk" type="button" onClick={onProfile} style={{ textDecoration: "underline" }}>
              내 프로필
            </button>
            을 저장하세요.
          </p>
        )}
        <ProgressBar step={busy} />
        {msg && <p className="warn" style={{ marginTop: 16 }}>{msg}</p>}
        <div style={{ marginTop: 16 }}>
          {res?.source === "pool" &&
            res.items.map((c) => (
              <button className="rank" type="button" key={c.companyId} disabled={!!busy} onClick={() => analyze(`/api/dart/company?id=${c.companyId}`, "pool")}>
                <span className="no">·</span>
                <span>
                  <b style={{ fontWeight: 500 }}>{c.name}</b>
                  <span className="badge">후보 풀</span>
                  <br />
                  <span className="muted">
                    {companyLine({ type: c.type, region: c.region, scale: c.scale, corp: { induty_code: c.induty_code } })}
                  </span>
                </span>
                <span />
                <span className="score">분석</span>
                <span className="muted">›</span>
              </button>
            ))}
          {res?.source === "dart" && (
            <>
              <p className="muted">후보 풀에 없어 DART 고유번호 목록에서 찾았습니다. 회사를 고르면 최신 정기보고서를 가져옵니다.</p>
              {res.items.map((c) => (
                <button className="rank" type="button" key={c.corp_code} disabled={!!busy} onClick={() => analyze(`/api/dart/company?corp_code=${c.corp_code}`, "search")}>
                  <span className="no">·</span>
                  <span>
                    <b style={{ fontWeight: 500 }}>{c.corp_name}</b>
                    <br />
                    <span className="muted">
                      {c.stock_code ? `상장 ${c.stock_code}` : "비상장"} · 고유번호 {c.corp_code}
                    </span>
                  </span>
                  <span />
                  <span className="score">가져오기</span>
                  <span className="muted">›</span>
                </button>
              ))}
            </>
          )}
        </div>
      </div>
    </section>
  );
}
