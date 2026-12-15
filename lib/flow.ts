"use client";
// 화면 동작 순서 (SPEC 3·7절). AI 호출은 서버 라우트로, 검증·판정은 lib/judge.ts로 한다.
import { getJson, postJson, sha1, type ApiResult } from "./client-api";
import { viewOf, type CompanyView, type ListItem } from "./company-view";
import { selectForOverview, type Overview } from "./overview";
import type { Weights } from "./score";
import type { RepoEvidence } from "./github";
import {
  analyze,
  OUT_OF_SCOPE,
  reasonKey,
  type ReasonOutcome,
  validateNeeds,
  validateEvidence,
  type Candidate,
  type EvidenceItem,
} from "./judge";
import { essaySentences } from "./preprocess";
import type { DirectionsResponse, EvidenceResponse, TagsResponse } from "./schemas";
import {
  dirKey,
  getDir,
  getItem,
  getOverview,
  getReason,
  KEYS,
  MANUAL_DAILY_MAX,
  overviewKey,
  putDir,
  putOverview,
  putReason,
  quotaUsed,
  ragKey,
  type RagHits,
  reasonCacheKey,
  setItem,
  spendQuota,
  type Quota,
  type CompanyRecord,
  type LastRec,
  type Profile,
  type SavedEvidence,
} from "./store";
import type { CompanyDoc, CompanyType, Cut, Evidence, Result, Sentence, Tag, TagSet } from "./types";

export const JOB_MAX = 200;
export const ESSAY_MAX = 2000;
export const TAG_NAME_MAX = 12;
export const TAGS_MAX = 20;
const CODE_BUDGET = 60_000; // 프롬프트 2에 보낼 코드 글자 수 상한
const CODE_MAX = 120;
const README_MAX = 300;

export type FilterType = "전체" | CompanyType;

export const tagSetInput = (ts: TagSet) => ({
  job: ts.job,
  tags: ts.tags.map((t) => ({ name: t.name, definition: t.definition })),
  out_of_scope: { definition: ts.out_of_scope.definition },
});
/** 프롬프트 1 v5: 검색 문장을 만들 때 회사 쪽 표현(company_terms)도 쓴다 */
const tagSetWithTerms = (ts: TagSet) => ({
  ...tagSetInput(ts),
  tags: ts.tags.map((t) => ({ name: t.name, definition: t.definition, company_terms: t.company_terms.slice(0, 10) })),
});

export async function makeTagSet(job: string, tags: Tag[], oos: string): Promise<TagSet> {
  const hash = await sha1(JSON.stringify({ tags: tags.map((t) => [t.name, t.definition]), oos }));
  return { job, tags, out_of_scope: { name: OUT_OF_SCOPE, definition: oos }, hash };
}

/** 지금 계산에 쓰는 태그 = 확정 목록 − 지운 태그 */
export const activeTags = (p: Profile) =>
  new Set((p.confirmed?.tags || []).map((t) => t.name).filter((n) => !p.disabled.includes(n)));

export const hasProfile = (p: Profile) => !!(p.confirmed && p.saved && p.saved.tagHash === p.confirmed.hash);

// ───── 프롬프트 0 ─────
export async function generateTags(job: string) {
  return llmPost<TagsResponse>("/api/llm/tags", { job });
}

// ───── 저장하고 근거 고르기 (전처리 + 프롬프트 2) ─────
export async function saveProfile(p: Profile): Promise<{ ok: true; profile: Profile; note: string } | { ok: false; message: string }> {
  const job = p.job.trim();
  if (!job) return { ok: false, message: "희망 직무를 먼저 적어 주세요." };
  if (!p.draftTags.length) return { ok: false, message: "태그를 먼저 만들어 주세요." };
  if (!p.outOfScope.trim()) return { ok: false, message: "태그 만들기로 '직무 밖' 기준을 먼저 받아 주세요." };
  if (!p.github.selected.length && !p.essay.trim()) return { ok: false, message: "레포를 고르거나 자기소개서를 입력하세요." };
  const confirmed = await makeTagSet(job, p.draftTags, p.outOfScope);

  let repos: RepoEvidence[] = [];
  if (p.github.selected.length) {
    const r = await postJson<RepoEvidence[]>("/api/github/files", { user: p.github.user, repos: p.github.selected });
    if (!r.ok) return { ok: false, message: r.message };
    repos = r.data;
  }
  const allCode = repos.flatMap((r) => r.blocks);
  const allReadme = repos.flatMap((r) => r.readme);
  const code: Evidence[] = [];
  let used = 0;
  for (const b of allCode) {
    if (code.length >= CODE_MAX || used + b.code.length > CODE_BUDGET) continue;
    code.push(b);
    used += b.code.length;
  }
  const readme = allReadme.slice(0, README_MAX);
  const essay = essaySentences(p.essay.slice(0, ESSAY_MAX));
  const sent: Evidence[] = [...code, ...readme, ...essay];
  if (!sent.length) return { ok: false, message: "고른 레포와 자기소개서에서 근거 후보를 만들지 못했습니다." };

  const r = await llmPost<EvidenceResponse>("/api/llm/evidence", {
    tagSet: tagSetInput(confirmed),
    code: code.map((c) => ({ id: c.id, code: c.kind === "코드" ? c.code : "" })),
    readme: readme.map((x) => ({ id: x.id, text: x.text })),
    essay: essay.map((x) => ({ id: x.id, text: x.text })),
  });
  if (!r.ok) return { ok: false, message: r.message };
  const v = validateEvidence(r.data.picks, sent, confirmed.tags.map((t) => t.name));
  const saved: SavedEvidence = {
    tagHash: confirmed.hash,
    evidence: sent,
    picks: v.picks,
    cut: v.cut,
    version: await sha1(JSON.stringify(sent.map((e) => [e.id, e.kind === "코드" ? e.code : e.text]))),
    sent: { code: code.length, readme: readme.length, essay: essay.length, codeTotal: allCode.length, readmeTotal: allReadme.length },
    repos: repos.map((x) => ({ full_name: x.full_name, team: x.team, files: x.files, skippedFiles: x.skippedFiles, blocks: x.blocks.length, readme: x.readme.length })),
    at: new Date().toISOString(),
  };
  const trimmed = allCode.length > code.length || allReadme.length > readme.length;
  return {
    ok: true,
    profile: { ...p, job, confirmed, disabled: [], saved },
    note: trimmed ? `근거 후보가 많아 코드 블록 ${allCode.length}개 중 ${code.length}개, README 문장 ${allReadme.length}개 중 ${readme.length}개만 보냈습니다.` : "",
  };
}

// ───── 회사 방향 고르기 (프롬프트 1, 묶음마다) ─────
/** 진행 표시: done/total은 AI 호출 수(캐시로 건너뛴 것은 세지 않음), 시각은 남은 시간 계산용 */
export type Step = { msg: string; done: number; total: number; startedAt: number; doneAt: number };
export type Progress = (s: Step) => void;

export function tracker(onProgress: Progress, total: number) {
  const now = Date.now();
  const t: Step = { msg: "", done: 0, total, startedAt: now, doneAt: now };
  return {
    say(msg: string) {
      t.msg = msg;
      onProgress({ ...t });
    },
    tick() {
      t.done++;
      t.doneAt = Date.now();
      onProgress({ ...t });
    },
  };
}
type Tracker = ReturnType<typeof tracker>;

// ───── 한도 대책 A (12/15): Gemini 분당 한도(429)면 알려 준 시간만큼 기다렸다가 다시 부른다 ─────
export const RATE_MAX_WAITS = 3;
const RATE_MAX_SECONDS = 90; // 이보다 길게 기다리라고 하면 기다리지 않고 멈춘다
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** AI 라우트 호출. 분당 한도면 진행 바에 남은 초를 보여 주며 기다린 뒤 다시 시도 (최대 3번). 하루 한도는 기다리지 않는다 */
async function llmPost<T>(url: string, body: unknown, tr?: Tracker): Promise<ApiResult<T>> {
  for (let i = 0; ; i++) {
    const r = await postJson<T>(url, body);
    if (r.ok || r.error !== "rate" || !r.retryAfter || r.retryAfter > RATE_MAX_SECONDS || i >= RATE_MAX_WAITS) return r;
    for (let left = r.retryAfter; left > 0; left--) {
      tr?.say(`Gemini 분당 요청 한도: ${left}초 뒤 다시 시도 (${i + 1}/${RATE_MAX_WAITS})`);
      await sleep(1000);
    }
  }
}

/** 이번에 할 프롬프트 1 호출 수. 색인이 있는 회사는 회사당 1번(v5), 없으면 캐시에 없는 묶음 수(v4) */
const plannedChunks = (view: CompanyView, ts: TagSet) =>
  view.rag
    ? getDir(ragKey(view.companyId, ts.hash))
      ? 0
      : 1
    : view.chunks.filter((ch) => !getDir(dirKey(view.companyId, ch.index, ts.hash))).length;

const STOP = new Set(["cap", "rate", "config", "network"]);

type RagData = DirectionsResponse & { retrieved: RagHits; sentences: Sentence[] };

async function analyzeChunks(view: CompanyView, ts: TagSet, failed: Record<number, string>, tr: Tracker, label: string) {
  let stop: { error: string; message: string } | null = null;
  // v5 (RAG): 코드가 태그마다 검색한 문장만 Gemini가 판단. 색인이 없다고 하면(no_index) 아래 v4로 넘어간다
  if (view.rag) {
    const k = ragKey(view.companyId, ts.hash);
    if (getDir(k)) return null;
    tr.say(`${label}${view.name} 태그별 근거 문장 검색 후 판단 중 (RAG)`);
    const r = await llmPost<RagData>("/api/llm/needs-rag", { tagSet: tagSetWithTerms(ts), companyId: view.companyId }, tr);
    if (r.ok) {
      tr.tick();
      putDir(k, r.data);
      delete failed[0];
      return null;
    }
    if (r.error !== "no_index") {
      tr.tick();
      failed[0] = r.error;
      return STOP.has(r.error) ? { error: r.error, message: r.message } : null;
    }
  }
  for (const [i, ch] of view.chunks.entries()) {
    const k = dirKey(view.companyId, ch.index, ts.hash);
    if (getDir(k)) continue;
    if (stop) {
      failed[ch.index] = stop.error;
      continue;
    }
    tr.say(`${label}${view.name} 직무 수요 근거 찾는 중 (문장 ${ch.sentences.length}개${view.chunks.length > 1 ? ` · ${i + 1}/${view.chunks.length}` : ""})`);
    const r = await llmPost<DirectionsResponse>("/api/llm/directions", { tagSet: tagSetInput(ts), sentences: ch.sentences }, tr);
    tr.tick();
    if (r.ok) {
      putDir(k, { needs: r.data.needs, out_of_scope_count: r.data.out_of_scope_count });
      delete failed[ch.index];
    } else {
      failed[ch.index] = r.error;
      if (STOP.has(r.error)) stop = { error: r.error, message: r.message };
    }
  }
  return stop;
}

function saveRecord(rec: CompanyRecord) {
  const all = getItem<Record<string, CompanyRecord>>(KEYS.companies, {});
  setItem(KEYS.companies, { ...all, [rec.view.companyId]: rec });
}

/** 1차 거르기에 쓰는 표현: 계산에 쓰는 태그의 company_terms와 태그 이름 (서버가 단어로 나눈다) */
export function companyTerms(p: Profile): string[] {
  const active = activeTags(p);
  return [...new Set((p.confirmed?.tags || []).filter((t) => active.has(t.name)).flatMap((t) => [...t.company_terms, t.name]))].filter(Boolean);
}

type ListResponse = { poolSize: number; weights: Weights; items: ListItem[]; companies: CompanyView[] };

/** 추천 받기: 조건에 맞는 회사 전체 목록을 받고, 관련도 위쪽 8곳은 바로 AI로 분석한다 */
export async function runRecommendation(p: Profile, type: FilterType, onProgress: Progress): Promise<{ ok: boolean; message: string }> {
  if (!hasProfile(p) || !p.confirmed) return { ok: false, message: "먼저 내 프로필을 등록하세요." };
  const ts = p.confirmed;
  const terms = companyTerms(p);
  if (!terms.length) return { ok: false, message: "지금 계산에 쓰는 태그가 없습니다. 내 프로필에서 저장하고 근거 고르기를 다시 눌러 주세요." };
  tracker(onProgress, 0).say("조건에 맞는 회사 목록 만들기 (AI 호출 없음)");
  const regions = p.regions ?? [];
  const industries = p.industries ?? [];
  const r = await postJson<ListResponse>("/api/companies/candidates", { terms, type, regions, industries });
  if (!r.ok) return { ok: false, message: r.message };
  let stop: { error: string; message: string } | null = null;
  const tr = tracker(onProgress, r.data.companies.reduce((n, v) => n + plannedChunks(v, ts), 0));
  for (const [i, view] of r.data.companies.entries()) {
    const prev = getItem<Record<string, CompanyRecord>>(KEYS.companies, {})[view.companyId];
    const failed: Record<number, string> = prev && prev.tagHash === ts.hash ? { ...prev.failed } : {};
    const s = await analyzeChunks(view, ts, failed, tr, `회사 ${i + 1}/${r.data.companies.length} · `);
    stop = stop || s;
    saveRecord({ view, origin: "pool", tagHash: ts.hash, failed, at: new Date().toISOString() });
  }
  const last: LastRec = {
    type,
    regions,
    industries,
    ids: r.data.companies.map((c) => c.companyId),
    items: r.data.items,
    weights: r.data.weights,
    tagHash: ts.hash,
    poolSize: r.data.poolSize,
    at: new Date().toISOString(),
  };
  setItem(KEYS.lastRec, last);
  if (!r.data.poolSize) return { ok: true, message: "고른 조건(구분·지역·업종)에 맞는 후보 회사가 없습니다. 조건을 넓혀 보세요." };
  if (!r.data.companies.length)
    return { ok: true, message: `조건에 맞는 ${r.data.poolSize}곳 중 태그 단어가 나오는 회사가 없어 자동 분석은 하지 않았습니다. 목록에서 직접 분석할 수 있습니다.` };
  return { ok: true, message: stop ? stop.message : "" };
}

/** 회사 하나를 분석 (묶음마다 프롬프트 1). DART에서 바로 가져온 회사는 사업 정리(프롬프트 4)도 이때 받는다 */
async function analyzeView(p: Profile, view: CompanyView, origin: "pool" | "search", onProgress: Progress, doc?: CompanyDoc) {
  const ts = p.confirmed!;
  const prev = getItem<Record<string, CompanyRecord>>(KEYS.companies, {})[view.companyId];
  const failed: Record<number, string> = prev && prev.tagHash === ts.hash ? { ...prev.failed } : {};
  const needOverview = origin === "search" && !!doc && !getOverview(overviewKey(doc.companyId, doc.source.rcept_no));
  const tr = tracker(onProgress, plannedChunks(view, ts) + (needOverview ? 1 : 0));
  const stop = await analyzeChunks(view, ts, failed, tr, "");
  saveRecord({ view, origin: prev?.origin === "pool" ? "pool" : origin, tagHash: ts.hash, failed, at: new Date().toISOString() });
  if (needOverview && !stop && doc) {
    tr.say("회사 사업 정리 중");
    await fetchOverviewForDoc(doc, tr);
    tr.tick();
  }
  return { ok: true as const, message: stop ? stop.message : "" };
}

/** 오늘 남은 직접 분석 수 */
export const manualLeft = (q: Quota | null) => Math.max(0, MANUAL_DAILY_MAX - quotaUsed(q));

/**
 * 직접 분석 (추천 목록의 분석하기, 회사 검색): 하루 MANUAL_DAILY_MAX곳까지.
 * 이미 지금 태그로 분석해 둔 회사는 AI를 부르지 않으므로 세지 않는다.
 */
export async function analyzeManual(p: Profile, url: string, origin: "pool" | "search", onProgress: Progress): Promise<{ ok: boolean; message: string; companyId?: string }> {
  if (!hasProfile(p) || !p.confirmed) return { ok: false, message: "먼저 내 프로필을 등록하세요 (저장하고 근거 고르기)." };
  const terms = companyTerms(p);
  if (!terms.length) return { ok: false, message: "지금 계산에 쓰는 태그가 없습니다. 내 프로필에서 저장하고 근거 고르기를 다시 눌러 주세요." };
  tracker(onProgress, 1).say(origin === "pool" ? "후보 풀 저장본 불러오는 중" : "DART에서 최신 정기보고서를 받아 전처리하는 중");
  const d = await getJson<CompanyDoc>(url);
  if (!d.ok) return { ok: false, message: d.message };
  const weights = getItem<LastRec>(KEYS.lastRec, null)?.weights;
  const view = viewOf(d.data, terms, weights);
  const needsAi = plannedChunks(view, p.confirmed) > 0;
  if (needsAi && manualLeft(getItem<Quota | null>(KEYS.quota, null)) <= 0)
    return { ok: false, message: `오늘 직접 분석 한도(${MANUAL_DAILY_MAX}곳)를 다 썼습니다. 이미 분석한 회사는 계속 볼 수 있고, 한도는 내일 다시 채워집니다.` };
  const r = await analyzeView(p, view, origin, onProgress, d.data);
  if (needsAi) spendQuota();
  return { ...r, companyId: d.data.companyId };
}

// ───── 회사 사업 정리 (프롬프트 4) ─────

async function fetchOverviewForDoc(doc: CompanyDoc, tr?: Tracker): Promise<string> {
  const sent = selectForOverview(doc.sentences).slice(0, 600);
  const r = await llmPost<Overview>("/api/llm/overview", { name: doc.name, total: doc.sentences.length, sentences: sent }, tr);
  if (!r.ok) return r.message;
  putOverview(overviewKey(doc.companyId, doc.source.rcept_no), r.data);
  return "";
}

/** 회사 상세를 열 때: 후보 풀 회사는 서버가 저장본을 읽어 정리한다. 이미 받았으면 다시 부르지 않는다 */
export async function ensureOverview(rec: CompanyRecord): Promise<string> {
  const k = overviewKey(rec.view.companyId, rec.view.source.rcept_no);
  if (getOverview(k)) return "";
  if (rec.origin !== "pool") return "회사 검색으로 가져온 회사라 사업 정리가 없습니다. 회사 검색에서 다시 분석하면 표시됩니다.";
  const r = await llmPost<Overview>("/api/llm/overview", { companyId: rec.view.companyId });
  if (!r.ok) return r.message;
  putOverview(k, r.data);
  return "";
}

export type CompanyAnalysis = {
  result: Result;
  candidates: Candidate[];
  skipped: number;
  picked: number;
  outOfScope: number;
  analyzedChunks: number;
  failed: Record<number, string>;
  pickedIds: Set<string>;
  pending: Candidate[];
  noNeed: string[]; // 지금 계산에 쓰는 태그 중 이 회사 보고서에서 수요 근거를 찾지 못한 태그
  mode: "rag" | "v4"; // rag = 프롬프트 1 v5(검색한 문장만 판단), v4 = 보고서 문장 2만 자에서 고르기
  sent: Sentence[]; // 프롬프트 1에 보낸 문장 (분석 전이면 보낼 예정인 v4 문장)
  retrieved?: RagHits; // v5: 태그마다 검색된 덩어리와 유사도
};

export function evidenceItems(p: Profile): EvidenceItem[] {
  if (!p.saved) return [];
  const byId = new Map(p.saved.evidence.map((e) => [e.id, e]));
  return p.saved.picks.map((pick) => ({ pick, evidence: byId.get(pick.id)! })).filter((x) => x.evidence);
}

export function computeCompany(p: Profile, rec: CompanyRecord): CompanyAnalysis | null {
  if (!p.confirmed || !p.saved) return null;
  const ts = p.confirmed;
  const tagNames = ts.tags.map((t) => t.name);
  const sentences = new Map<string, Sentence>();
  const directions: ReturnType<typeof validateNeeds>["picks"] = [];
  const cut: Cut[] = [];
  let outOfScope = 0;
  let analyzedChunks = 0;
  const rag = getDir(ragKey(rec.view.companyId, ts.hash));
  if (rag?.retrieved && rag.sentences) {
    // v5: 태그마다 검색된 번호만 인정 (v4 결과가 남아 있어도 쓰지 않는다)
    for (const s of rag.sentences) sentences.set(s.id, s);
    const allowed = new Map(rag.retrieved.map((h) => [h.tag, new Set(h.hits.flatMap((x) => x.ids))]));
    const v = validateNeeds(rag.needs || [], sentences.keys(), tagNames, allowed);
    directions.push(...v.picks);
    cut.push(...v.cut);
    outOfScope = rag.out_of_scope_count;
    analyzedChunks = 1;
  } else for (const ch of rec.view.chunks) {
    for (const s of ch.sentences) sentences.set(s.id, s);
    const d = getDir(dirKey(rec.view.companyId, ch.index, ts.hash));
    if (!d) continue;
    analyzedChunks++;
    const v = validateNeeds(d.needs || [], ch.sentences.map((s) => s.id), tagNames);
    directions.push(...v.picks.filter((x) => !directions.some((y) => y.tag === x.tag)));
    cut.push(...v.cut);
    outOfScope += d.out_of_scope_count;
  }
  const reasons: Record<string, ReasonOutcome | undefined> = {};
  const { result, candidates, skipped } = analyze({
    directions,
    directionCut: cut,
    sentences,
    evidence: evidenceItems(p),
    activeTags: activeTags(p),
    reasons: new Proxy(reasons, {
      get: (_, k: string) => getReason(reasonCacheKey(ts.hash, p.saved!.version, rec.view.companyId, k)),
    }),
  });
  const pending = candidates.filter((c) => !getReason(reasonCacheKey(ts.hash, p.saved!.version, rec.view.companyId, reasonKey(c))));
  return {
    result,
    candidates,
    skipped,
    picked: directions.length,
    outOfScope,
    analyzedChunks,
    failed: rec.failed,
    pickedIds: new Set(directions.flatMap((d) => d.ids)),
    pending,
    noNeed: analyzedChunks ? ts.tags.map((t) => t.name).filter((n) => activeTags(p).has(n) && !directions.some((d) => d.tag === n)) : [],
    mode: rag?.retrieved ? "rag" : "v4",
    sent: rag?.sentences ?? rec.view.chunks.flatMap((ch) => ch.sentences),
    retrieved: rag?.retrieved,
  };
}

/** 회사 상세를 열 때: 아직 이유가 없는 맞는 점 후보를 한 번에 프롬프트 3 v3로 (한도 대책 B, 20건씩) */
export async function fetchReasons(p: Profile, rec: CompanyRecord, pending: Candidate[], onProgress: Progress): Promise<string> {
  if (!p.confirmed || !p.saved) return "";
  const groups: Candidate[][] = [];
  for (let i = 0; i < pending.length; i += REASON_BATCH) groups.push(pending.slice(i, i + REASON_BATCH));
  const tr = tracker(onProgress, groups.length);
  for (const [gi, group] of groups.entries()) {
    tr.say(`맞는 점 ${group.length}건 이유 확인 중${groups.length > 1 ? ` (${gi + 1}/${groups.length})` : ""}`);
    const r = await llmPost<ReasonOutcome[]>(
      "/api/llm/reason",
      {
        job: p.confirmed.job,
        pairs: group.map((c) => ({
          tag: c.direction.tag,
          company: c.sentence,
          evidence: { id: c.evidence.id, kind: c.evidence.kind, text: c.evidence.kind === "코드" ? c.evidence.code : c.evidence.text },
          quote_words: c.pick.quote_words,
        })),
      },
      tr,
    );
    tr.tick();
    const keyOf = (c: Candidate) => reasonCacheKey(p.confirmed!.hash, p.saved!.version, rec.view.companyId, reasonKey(c));
    if (r.ok) group.forEach((c, i) => putReason(keyOf(c), r.data[i] ?? { failed: true }));
    else if (r.error === "format") group.forEach((c) => putReason(keyOf(c), { failed: true }));
    else return r.message; // 한도 초과 등: 멈추고 캐시된 결과만 보여 준다
  }
  return "";
}
const REASON_BATCH = 20; // 서버 입력 상한(REASON_PAIRS_MAX)과 같게

export const FAIL_LABEL: Record<string, string> = {
  format: "AI 응답 형식 오류 2회",
  cap: "오늘 분석 한도 초과",
  rate: "Gemini 요청 한도",
  config: "서버 설정 오류",
  network: "연결 실패",
  api: "AI 호출 실패",
  input: "요청 형식 오류",
};
