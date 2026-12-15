"use client";
// 화면 4개(내 프로필 / 추천 / 회사 상세 / 회사 검색)를 한 페이지에서 바꿔 보여 준다 (demo/index.html 구성).
import { useState } from "react";
import { hasProfile, runRecommendation, type FilterType, type Step } from "@/lib/flow";
import { EMPTY_PROFILE, KEYS, usePersisted } from "@/lib/store";
import DetailView from "./DetailView";
import ProfileView from "./ProfileView";
import RecView from "./RecView";
import SearchView from "./SearchView";
import { single } from "./ProgressBar";

export type View = "profile" | "rec" | "detail" | "search";

export default function App() {
  const [profile] = usePersisted(KEYS.profile, EMPTY_PROFILE);
  const [view, setView] = useState<View | null>(null);
  const [prev, setPrev] = useState<View>("rec");
  const [companyId, setCompanyId] = useState<string>("");
  const [filter, setFilter] = useState<FilterType>("전체");
  const [busy, setBusy] = useState<Step | null>(null);
  const [recMsg, setRecMsg] = useState("");
  const [profileMsg, setProfileMsg] = useState("");

  const ready = hasProfile(profile);
  const current: View = view ?? (ready ? "rec" : "profile");

  const show = (v: View) => {
    if (v !== "detail") setPrev(v);
    else if (current !== "detail") setPrev(current);
    setView(v);
    window.scrollTo(0, 0);
  };
  const open = (id: string) => {
    setCompanyId(id);
    show("detail");
  };

  async function recommend(type: FilterType = filter) {
    if (busy) return;
    if (!hasProfile(profile)) {
      setProfileMsg("추천을 받으려면 먼저 내 프로필을 등록하세요 (저장하고 근거 고르기).");
      show("profile");
      return;
    }
    show("rec");
    setRecMsg("");
    setBusy(single("추천 준비 중"));
    const r = await runRecommendation(profile, type, setBusy);
    setBusy(null);
    setRecMsg(r.message);
  }

  const navCurrent = current === "detail" ? prev : current;
  return (
    <div className="wrap">
      <nav aria-label="주 메뉴">
        <span className="logo">근거 매칭</span>
        {(
          [
            ["rec", "추천"],
            ["search", "회사 검색"],
            ["profile", "내 프로필"],
          ] as const
        ).map(([v, label]) => (
          <button key={v} className="nl" type="button" aria-current={navCurrent === v ? "page" : "false"} onClick={() => show(v)}>
            {label}
          </button>
        ))}
        <button className="pill fill" type="button" onClick={() => recommend()} disabled={!!busy}>
          추천 받기
        </button>
      </nav>
      <main>
        {current === "profile" && <ProfileView msg={profileMsg} setMsg={setProfileMsg} onRecommend={() => recommend()} />}
        {current === "rec" && (
          <RecView
            filter={filter}
            setFilter={setFilter}
            busy={busy}
            message={recMsg}
            onRun={(t) => recommend(t)}
            onOpen={open}
            onProfile={() => show("profile")}
          />
        )}
        {current === "detail" && <DetailView companyId={companyId} onBack={() => show(prev)} onProfile={() => show("profile")} />}
        {current === "search" && <SearchView onOpen={open} onProfile={() => show("profile")} />}
      </main>
      <footer>
        회사 문장은 금융감독원 OpenDART 공시 원문(사업보고서 등 정기보고서의 &ldquo;사업의 내용&rdquo;)에서 가져와 번호만 붙였습니다. 지원자 근거는 입력한 자기소개서와
        공개 GitHub 레포입니다. 프로필·자기소개서·분석 결과는 이 브라우저(localStorage)에만 저장되고, 분석할 때만 서버를 거쳐 Google Gemini로 보냅니다. 실명·연락처는
        넣지 마세요.
      </footer>
    </div>
  );
}
