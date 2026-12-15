"use client";
import { useState } from "react";
import { getJson } from "@/lib/client-api";
import { activeTags, ESSAY_MAX, generateTags, hasProfile, JOB_MAX, saveProfile, TAG_NAME_MAX, TAGS_MAX, type Step } from "@/lib/flow";
import type { RepoInfo } from "@/lib/github";
import { essaySentences } from "@/lib/preprocess";
import { EMPTY_PROFILE, KEYS, usePersisted, type Profile } from "@/lib/store";
import type { Tag } from "@/lib/types";
import { INDUSTRY_LABELS } from "@/lib/industry";
import { SIDO_SHORT } from "@/lib/region";
import ProgressBar, { single } from "./ProgressBar";

export default function ProfileView({ msg, setMsg, onRecommend }: { msg: string; setMsg: (m: string) => void; onRecommend: () => void }) {
  const [p, setP] = usePersisted(KEYS.profile, EMPTY_PROFILE);
  const [jobNote, setJobNote] = useState("프롬프트 0이 이 문장으로 태그 목록을 만듭니다.");
  const [newTag, setNewTag] = useState("");
  const [ghErr, setGhErr] = useState("");
  const [essayNote, setEssayNote] = useState("");
  const [busy, setBusy] = useState("");
  const [step, setStep] = useState<Step | null>(null); // 태그 만들기·근거 고르기 진행 바
  const [saveNote, setSaveNote] = useState("");

  const update = (patch: Partial<Profile>) => setP((cur) => ({ ...cur, ...patch }));
  const regions = p.regions ?? [];
  const toggleRegion = (r: string) => {
    const next = regions.includes(r) ? regions.filter((x) => x !== r) : [...regions, r];
    update({ regions: SIDO_SHORT.filter((x) => next.includes(x)) }); // 목록 순서로 저장
  };
  const industries = p.industries ?? [];
  const toggleIndustry = (g: string) => {
    const next = industries.includes(g) ? industries.filter((x) => x !== g) : [...industries, g];
    update({ industries: INDUSTRY_LABELS.filter((x) => next.includes(x)) });
  };
  const confirmedNames = new Set((p.confirmed?.tags || []).map((t) => t.name));
  const added = p.draftTags.filter((t) => !confirmedNames.has(t.name));

  async function makeTags() {
    const job = p.job.trim();
    if (!job) {
      setJobNote("희망 직무를 먼저 적어 주세요.");
      return;
    }
    setBusy("tags");
    setJobNote("");
    setStep(single("태그를 만드는 중 (AI 1번)"));
    const r = await generateTags(job);
    setBusy("");
    setStep(null);
    if (!r.ok) {
      setJobNote(r.message);
      return;
    }
    const tags = r.data.tags.slice(0, TAGS_MAX);
    const names = new Set(tags.map((t) => t.name));
    // 이미 확정한 목록이 있으면, 새 목록에 없는 확정 태그는 저장 전까지 계산에서 뺀다
    const disabled = p.confirmed ? p.confirmed.tags.map((t) => t.name).filter((n) => !names.has(n)) : [];
    update({ job, draftTags: tags, outOfScope: r.data.out_of_scope.definition, disabled });
    setJobNote(
      `태그 ${r.data.tags.length}개를 만들었습니다. 필요 없는 태그는 ×로 지우세요.` +
        (p.confirmed ? " 태그 목록이 바뀌었으니 저장하고 근거 고르기를 다시 눌러 주세요." : ""),
    );
  }

  function removeTag(name: string) {
    update({
      draftTags: p.draftTags.filter((t) => t.name !== name),
      // 확정한 태그를 지우면 AI를 다시 부르지 않고 계산에서만 뺀다
      disabled: confirmedNames.has(name) && !p.disabled.includes(name) ? [...p.disabled, name] : p.disabled,
    });
  }

  function addTag() {
    const name = newTag.trim().slice(0, TAG_NAME_MAX);
    setNewTag("");
    if (!name || p.draftTags.some((t) => t.name === name) || name === "직무 밖") return;
    if (p.draftTags.length >= TAGS_MAX) {
      setJobNote(`태그는 ${TAGS_MAX}개까지 둘 수 있습니다.`);
      return;
    }
    const restored = p.confirmed?.tags.find((t) => t.name === name);
    const tag: Tag = restored || { name, definition: name, company_terms: [name], applicant_terms: [name] };
    update({ draftTags: [...p.draftTags, tag], disabled: p.disabled.filter((d) => d !== name) });
  }

  async function loadRepos() {
    const user = p.github.user.trim();
    setGhErr("");
    if (!user) {
      setGhErr("GitHub 사용자명을 입력하세요.");
      return;
    }
    setBusy("gh");
    const r = await getJson<RepoInfo[]>(`/api/github/repos?user=${encodeURIComponent(user)}`);
    setBusy("");
    if (!r.ok) {
      setGhErr(r.message); // 이미 불러온 데이터는 그대로 둔다
      return;
    }
    update({ github: { user, repos: r.data, selected: p.github.selected.filter((s) => r.data.some((x) => x.full_name === s)) } });
  }

  function toggleRepo(full: string) {
    const sel = p.github.selected;
    if (sel.includes(full)) update({ github: { ...p.github, selected: sel.filter((s) => s !== full) } });
    else if (sel.length < 3) update({ github: { ...p.github, selected: [...sel, full] } });
  }

  function onEssayPaste(e: React.ClipboardEvent<HTMLTextAreaElement>) {
    const t = e.currentTarget;
    const incoming = e.clipboardData.getData("text").length;
    const room = ESSAY_MAX - (t.value.length - (t.selectionEnd - t.selectionStart));
    if (incoming > room) setEssayNote(`붙여 넣은 글이 2,000자를 넘어 ${(incoming - room).toLocaleString()}자는 입력되지 않았습니다.`);
  }

  async function save() {
    setMsg("");
    setSaveNote("");
    setBusy("save");
    setStep(single("자료를 모아 근거를 고르는 중 (AI 1번)"));
    const r = await saveProfile(p);
    setBusy("");
    setStep(null);
    if (!r.ok) {
      setMsg(r.message);
      return;
    }
    setP(r.profile);
    setSaveNote(r.note);
  }

  const essayLen = p.essay.length;
  const essayIds = essaySentences(p.essay);
  const paraCount = p.essay.split("\n").filter((x) => x.trim()).length;
  const saved = p.saved;
  const ready = hasProfile(p);
  const active = activeTags(p);
  const savedEssay = saved?.evidence.filter((e) => e.kind === "자기소개서").map((e) => e.text).join("\n");
  const essayChanged = !!saved && savedEssay !== essayIds.map((e) => e.text).join("\n");
  const byId = new Map((saved?.evidence || []).map((e) => [e.id, e]));
  const picks = (saved?.picks || []).filter((x) => active.has(x.tag));

  return (
    <section>
      <div className="head">
        <h1 className="serif">내 프로필</h1>
        <p>희망 직무를 글로 적으면 역량 태그를 만들고, 레포와 자기소개서에서 그 태그의 근거를 골라 둡니다.</p>
      </div>
      <div className="stack">
        <div className="art">
          <span className="f" id="region-label">
            희망 지역 (여러 개 선택 가능, 회사 본사 소재지 기준)
          </span>
          <div className="chips" role="group" aria-labelledby="region-label">
            <button className="chip" type="button" aria-pressed={regions.length === 0} onClick={() => update({ regions: [] })}>
              전국
            </button>
            {SIDO_SHORT.map((r) => (
              <button key={r} className="chip" type="button" aria-pressed={regions.includes(r)} onClick={() => toggleRegion(r)}>
                {r}
              </button>
            ))}
          </div>
          <p className="muted" style={{ margin: "10px 0 0" }}>
            {regions.length ? `추천 받기 때 ${regions.join(", ")}에 본사가 있는 회사만 후보로 씁니다.` : "지역을 고르지 않으면 전국 회사를 후보로 씁니다."} 회사 검색은
            지역과 관계없이 찾습니다.
          </p>
          <span className="f" id="industry-label" style={{ marginTop: 18 }}>
            희망 업종 (여러 개 선택 가능, DART 업종 코드 기준)
          </span>
          <div className="chips" role="group" aria-labelledby="industry-label">
            <button className="chip" type="button" aria-pressed={industries.length === 0} onClick={() => update({ industries: [] })}>
              전체
            </button>
            {INDUSTRY_LABELS.map((g) => (
              <button key={g} className="chip" type="button" aria-pressed={industries.includes(g)} onClick={() => toggleIndustry(g)}>
                {g}
              </button>
            ))}
          </div>
          <p className="muted" style={{ margin: "10px 0 0" }}>
            {industries.length
              ? `추천 받기 때 ${industries.join(", ")} 업종 회사만 후보로 씁니다.`
              : "업종을 고르지 않으면 모든 업종을 후보로 씁니다."}{" "}
            지주회사(예: ○○홀딩스)는 사업 내용과 달리 지주회사로 따로 묶여 있습니다.
          </p>
        </div>

        <div className="art">
          <label className="f" htmlFor="job">
            희망 직무 (자유롭게 적기, 최대 200자)
          </label>
          <textarea className="t job" id="job" maxLength={JOB_MAX} value={p.job} onChange={(e) => update({ job: e.target.value })} />
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "center", marginTop: 12 }}>
            <span className="muted">{jobNote}</span>
            <button className="pill sm" type="button" onClick={makeTags} disabled={!p.job.trim() || !!busy}>
              {busy === "tags" ? "만드는 중…" : "태그 만들기"}
            </button>
          </div>
          {busy === "tags" && <ProgressBar step={step} />}
          <div className="tags">
            {p.draftTags.length ? (
              p.draftTags.map((t) => (
                <span className="tg" key={t.name} title={t.definition}>
                  {t.name}
                  <button type="button" aria-label={`${t.name} 삭제`} onClick={() => removeTag(t.name)}>
                    ×
                  </button>
                </span>
              ))
            ) : (
              <span className="muted">태그가 없습니다. 희망 직무를 적고 태그 만들기를 누르세요.</span>
            )}
          </div>
          <div className="inl">
            <input
              className="t"
              maxLength={TAG_NAME_MAX}
              placeholder="태그 직접 추가 (12자 이내)"
              value={newTag}
              onChange={(e) => setNewTag(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && addTag()}
            />
            <button className="pill sm" type="button" onClick={addTag}>
              추가
            </button>
          </div>
          <p className="muted" style={{ margin: "10px 0 0" }}>
            직무 밖으로 거르는 기준: {p.outOfScope || "태그를 만들면 표시됩니다."}
          </p>
          {p.confirmed && p.disabled.length > 0 && (
            <p className="muted" style={{ margin: "6px 0 0" }}>
              지운 태그 {p.disabled.join(", ")}: AI를 다시 부르지 않고 계산에서만 뺍니다.
            </p>
          )}
          {p.confirmed && added.length > 0 && (
            <p className="err">새로 추가한 태그({added.map((t) => t.name).join(", ")})는 저장하고 근거 고르기를 다시 눌러야 반영됩니다.</p>
          )}
        </div>

        <div className="two">
          <div className="art">
            <label className="f" htmlFor="gh">
              GitHub 사용자명 (없으면 비워 두고 자기소개서만 입력)
            </label>
            <div className="inl">
              <input
                className="t"
                id="gh"
                autoComplete="off"
                value={p.github.user}
                onChange={(e) => update({ github: { ...p.github, user: e.target.value } })}
                onKeyDown={(e) => e.key === "Enter" && loadRepos()}
              />
              <button className="pill" type="button" onClick={loadRepos} disabled={!!busy}>
                {busy === "gh" ? "불러오는 중…" : "불러오기"}
              </button>
            </div>
            <p className="err">{ghErr}</p>
            {p.github.repos.length ? (
              <>
                <p className="muted" style={{ margin: "0 0 4px" }}>
                  공개 레포 {p.github.repos.length}개 · 최대 3개 선택 ({p.github.selected.length}/3)
                </p>
                {p.github.repos.map((r) => {
                  const on = p.github.selected.includes(r.full_name);
                  return (
                    <div className="repo" key={r.full_name}>
                      <label>
                        <input type="checkbox" checked={on} disabled={!on && p.github.selected.length >= 3} onChange={() => toggleRepo(r.full_name)} />
                        <span>
                          <span className="nm">{r.name}</span> <span className="muted">{r.language || ""}</span>
                          {r.fork && <span className="badge">fork</span>}
                          {r.description && <div className="muted">{r.description}</div>}
                          <div className="muted">최근 수정 {r.updated_at.slice(0, 10)}</div>
                        </span>
                      </label>
                    </div>
                  );
                })}
              </>
            ) : (
              <p className="muted">사용자명을 입력하고 불러오기를 누르세요.</p>
            )}
          </div>
          <div className="art">
            <label className="f" htmlFor="essay">
              자기소개서 (실명·연락처 제외, 문단은 줄바꿈으로 구분)
            </label>
            <textarea
              className="t"
              id="essay"
              maxLength={ESSAY_MAX}
              value={p.essay}
              onPaste={onEssayPaste}
              onChange={(e) => {
                update({ essay: e.target.value.slice(0, ESSAY_MAX) });
                if (e.target.value.length < ESSAY_MAX) setEssayNote("");
              }}
            />
            <div className={`count${essayLen >= ESSAY_MAX ? " over" : ""}`}>
              <span>공백 포함</span>
              <span>
                <b>{essayLen.toLocaleString()}</b> / 2,000자
              </span>
            </div>
            <div className="bar2">
              <i style={{ width: `${Math.min(100, (essayLen / ESSAY_MAX) * 100)}%` }} />
            </div>
            <p className="err" style={{ minHeight: 0 }}>
              {essayNote}
            </p>
            <p className="muted" style={{ margin: "8px 0 0" }}>
              {paraCount ? `문단 ${paraCount}개 · 문장 ${essayIds.length}개 (E-1-1 ~ ${essayIds[essayIds.length - 1]?.id})` : ""}
            </p>
            <p className="err">{msg}</p>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
              <button className="pill fill" type="button" onClick={save} disabled={!!busy}>
                {busy === "save" ? "근거 고르는 중…" : "저장하고 근거 고르기"}
              </button>
            </div>
            {busy === "save" && <ProgressBar step={step} />}
          </div>
        </div>

        {saved && (
          <div className="art">
            <p className="tag">내 근거 · 프롬프트 2 결과 (번호와 인용 단어만 받고 원문은 그대로 사용)</p>
            {!ready && <p className="warn">태그 목록이 저장한 뒤에 바뀌었습니다. 저장하고 근거 고르기를 다시 눌러 주세요.</p>}
            {essayChanged && <p className="warn">자기소개서를 저장한 뒤에 고쳤습니다. 저장하고 근거 고르기를 다시 눌러야 반영됩니다.</p>}
            <p className="muted" style={{ margin: "0 0 8px" }}>
              보낸 근거 후보: 코드 블록 {saved.sent.code}개 · README 문장 {saved.sent.readme}개 · 자기소개서 문장 {saved.sent.essay}개
              {saved.repos.map((r) => ` · ${r.full_name}${r.team ? " (팀 레포: 내 커밋이 바꾼 파일만)" : ""} 파일 ${r.files}개`).join("")}
            </p>
            {saveNote && <p className="muted">{saveNote}</p>}
            {picks.length ? (
              picks.map((x) => {
                const e = byId.get(x.id);
                return (
                  <div className="ev" key={`${x.id}|${x.tag}`}>
                    <span className="badge" style={{ margin: 0 }}>
                      {e?.kind}
                    </span>
                    <span>
                      <b style={{ fontWeight: 500 }}>{x.tag}</b> · 인용 단어: {x.quote_words.map((w) => `“${w}”`).join(", ")}
                      <br />
                      <code>{x.id}</code>
                    </span>
                  </div>
                );
              })
            ) : (
              <p className="muted">현재 태그로 고른 근거가 없습니다. 추천에서는 회사 방향이 모두 부족한 점으로 표시됩니다.</p>
            )}
            {saved.cut.length > 0 && (
              <div className="cut">
                <span className="no-ok">버린 근거 {saved.cut.length}</span>
                {saved.cut.map((c, i) => (
                  <div key={i} style={{ marginTop: 6 }}>
                    <span className="id">{c.what}</span> {c.why}
                  </div>
                ))}
              </div>
            )}
            <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 16 }}>
              <button className="pill fill" type="button" onClick={onRecommend} disabled={!ready}>
                추천 보기
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
