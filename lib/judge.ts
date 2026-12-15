// SPEC 8절 판정 규칙. AI는 번호·태그·인용 단어만 돌려주고, 맞는 점/부족한 점/일치도는 여기서 코드로 정한다.
// 12/11 변경(v4): 회사 쪽 단위가 "문장 하나"에서 "태그 하나의 직무 수요 근거"로 바뀌었다 (개발기록 12단계).
import { rawCode } from "./preprocess";
import type { CompanyPick, Cut, Evidence, EvidencePick, Match, Result, Sentence } from "./types";

export const OUT_OF_SCOPE = "직무 밖";

export type RawEvidencePick = EvidencePick;

/** 근거 원문: 코드는 줄 번호를 뗀 원문, 나머지는 문장 그대로 */
export function evidenceText(e: Evidence): string {
  return e.kind === "코드" ? rawCode(e.code) : e.text;
}

export type RawNeed = { tag: string; level: CompanyPick["type"]; ids: string[] };
export const NEED_IDS_MAX = 2;

/**
 * 규칙 1 (v4): 태그마다 직무 수요 근거. 보낸 목록에 없는 번호는 "번호 없음", 목록 밖 태그는 "목록 밖 태그"로 제외하고,
 * 같은 태그가 다시 나오면 처음 것만 쓴다. 남은 번호가 없으면 그 태그는 근거 없음.
 * v5(RAG): allowed가 있으면 그 태그 아래에 검색해 붙인 번호만 인정한다. 보낸 문장이지만 다른 태그 검색 결과면 "검색 결과 밖 번호".
 */
export function validateNeeds(
  needs: RawNeed[],
  sentenceIds: Iterable<string>,
  tagNames: string[],
  allowed?: Map<string, Set<string>>,
): { picks: CompanyPick[]; cut: Cut[] } {
  const ids = new Set(sentenceIds);
  const tags = new Set(tagNames);
  const seen = new Set<string>();
  const out: CompanyPick[] = [];
  const cut: Cut[] = [];
  for (const n of needs) {
    if (n.tag === OUT_OF_SCOPE) continue; // "직무 밖"은 수요가 아니므로 계산에서 뺀다
    if (!tags.has(n.tag)) {
      cut.push({ what: `회사 ${n.ids.join("·") || "번호 없음"} (${n.tag})`, why: "목록 밖 태그" });
      continue;
    }
    if (seen.has(n.tag)) continue;
    const ok: string[] = [];
    for (const id of n.ids) {
      if (!ids.has(id)) cut.push({ what: `회사 ${id} (${n.tag})`, why: "번호 없음" });
      else if (allowed && !allowed.get(n.tag)?.has(id)) cut.push({ what: `회사 ${id} (${n.tag})`, why: "검색 결과 밖 번호" });
      else if (!ok.includes(id) && ok.length < NEED_IDS_MAX) ok.push(id);
    }
    if (!ok.length) continue;
    seen.add(n.tag);
    out.push({ id: ok[0], ids: ok, type: n.level, tag: n.tag });
  }
  return { picks: out, cut };
}

/** 규칙 1·2: 근거 번호·태그 검사, quote_words가 원문에 글자 그대로 있는지 검사 */
export function validateEvidence(
  picks: RawEvidencePick[],
  evidence: Evidence[],
  tagNames: string[],
): { picks: EvidencePick[]; cut: Cut[] } {
  const byId = new Map(evidence.map((e) => [e.id, e]));
  const tags = new Set(tagNames);
  const seen = new Set<string>();
  const out: EvidencePick[] = [];
  const cut: Cut[] = [];
  for (const p of picks) {
    const e = byId.get(p.id);
    if (!e) cut.push({ what: `근거 ${p.id} (${p.tag})`, why: "번호 없음" });
    else if (!tags.has(p.tag)) cut.push({ what: `근거 ${p.id} (${p.tag})`, why: "목록 밖 태그" });
    else if (!p.quote_words.length || !p.quote_words.every((w) => w && evidenceText(e).includes(w)))
      cut.push({ what: `근거 ${p.id} (${p.tag})`, why: "인용 단어 불일치" });
    else if (!seen.has(`${p.id}|${p.tag}`)) {
      seen.add(`${p.id}|${p.tag}`);
      out.push({ id: p.id, tag: p.tag, quote_words: p.quote_words });
    }
  }
  return { picks: out, cut };
}

const KIND_RANK: Record<Evidence["kind"], number> = { 코드: 0, README: 1, 자기소개서: 2 };

function essayOrder(id: string): [number, number] {
  const m = /^E-(\d+)-(\d+)$/.exec(id);
  return m ? [Number(m[1]), Number(m[2])] : [Infinity, Infinity];
}

export type EvidenceItem = { pick: EvidencePick; evidence: Evidence };

/** 규칙 3: 같은 레포·같은 태그면 코드 > README 하나만, 같은 태그의 자기소개서는 가장 앞 문장 하나만 */
export function dedupeEvidence(items: EvidenceItem[]): EvidenceItem[] {
  const best = new Map<string, EvidenceItem>();
  const order: string[] = [];
  for (const it of items) {
    const e = it.evidence;
    const key = e.kind === "자기소개서" ? `E|${it.pick.tag}` : `${e.repo}|${it.pick.tag}`;
    const cur = best.get(key);
    if (!cur) {
      best.set(key, it);
      order.push(key);
      continue;
    }
    if (e.kind === "자기소개서") {
      const [a1, a2] = essayOrder(e.id);
      const [b1, b2] = essayOrder(cur.evidence.id);
      if (a1 < b1 || (a1 === b1 && a2 < b2)) best.set(key, it);
    } else if (KIND_RANK[e.kind] < KIND_RANK[cur.evidence.kind]) best.set(key, it);
  }
  return order.map((k) => best.get(k) as EvidenceItem);
}

export type Candidate = { direction: CompanyPick; sentence: Sentence; evidence: Evidence; pick: EvidencePick };

/** 규칙 4·6: 같은 태그 근거가 있으면 맞는 점 후보(코드 > README > 자기소개서), 없으면 부족한 점 */
export function pair(
  directions: CompanyPick[],
  sentences: Map<string, Sentence>,
  evidence: EvidenceItem[],
): { candidates: Candidate[]; gap: { direction: CompanyPick; sentence: Sentence }[] } {
  const candidates: Candidate[] = [];
  const gap: { direction: CompanyPick; sentence: Sentence }[] = [];
  for (const d of directions) {
    const sentence = sentences.get(d.id);
    if (!sentence) continue;
    const same = evidence
      .map((x, i) => ({ x, i }))
      .filter(({ x }) => x.pick.tag === d.tag)
      .sort((a, b) => KIND_RANK[a.x.evidence.kind] - KIND_RANK[b.x.evidence.kind] || a.i - b.i);
    if (same.length) candidates.push({ direction: d, sentence, evidence: same[0].x.evidence, pick: same[0].x.pick });
    else gap.push({ direction: d, sentence });
  }
  return { candidates, gap };
}

export type ReasonOutcome = { reason: string } | { weak: true } | { failed: true };

/**
 * 프롬프트 3 v3 응답 → 보낸 순서대로 결과. P-번호가 없거나 겹치면 처음 것만, 빠진 항목·빈 이유는 failed(이유를 받지 못함).
 * weak가 true면 이유가 같이 와도 weak로 본다.
 */
export function validateReasons(items: { pair: string; reason?: string; weak?: boolean }[], count: number): ReasonOutcome[] {
  const out: (ReasonOutcome | undefined)[] = Array.from({ length: count }, () => undefined);
  for (const it of items) {
    const m = /^P-(\d+)$/.exec(it.pair.trim());
    const i = m ? Number(m[1]) - 1 : -1;
    if (i < 0 || i >= count || out[i]) continue;
    if (it.weak === true) out[i] = { weak: true };
    else if (it.reason && it.reason.trim()) out[i] = { reason: it.reason.trim() };
  }
  return out.map((x) => x ?? { failed: true });
}
export const reasonKey = (c: Candidate) => `${c.direction.id}|${c.evidence.id}|${c.direction.tag}`;

/** 규칙 5·7: 이유 확인(weak이면 제외), 일치도 = 맞는 점 ÷ (맞는 점 + 부족한 점 + 연결 약함) */
export function buildResult(args: {
  candidates: Candidate[];
  gap: { direction: CompanyPick; sentence: Sentence }[];
  cut: Cut[];
  reasons: Record<string, ReasonOutcome | undefined>;
  low: boolean;
}): Result {
  const fit: Match[] = [];
  const cut: Cut[] = [...args.cut];
  let weak = 0;
  for (const c of args.candidates) {
    const r = args.reasons[reasonKey(c)];
    if (r && "weak" in r) {
      weak++;
      cut.push({ what: `회사 ${c.sentence.id} ↔ 근거 ${c.evidence.id} (${c.direction.tag})`, why: "연결 약함" });
    } else fit.push({ ...c, reason: r && "reason" in r ? r.reason : "" });
  }
  const direct = [...args.candidates, ...args.gap].filter((x) => x.direction.type === "직접").length;
  return { fit, gap: args.gap, cut, total: fit.length + args.gap.length + weak, low: args.low, direct };
}

export const fitRatio = (r: Result) => (r.total ? r.fit.length / r.total : 0);

/** 규칙 8: 직무 수요 근거 적음은 맨 아래, 그다음 맞는 점 개수, 직접 근거 태그 수, 일치도 */
export function rank<T extends { result: Result }>(rows: T[]): T[] {
  return rows
    .map((row, i) => ({ row, i }))
    .sort(
      (a, b) =>
        Number(a.row.result.low) - Number(b.row.result.low) ||
        b.row.result.fit.length - a.row.result.fit.length ||
        (b.row.result.direct ?? 0) - (a.row.result.direct ?? 0) ||
        fitRatio(b.row.result) - fitRatio(a.row.result) ||
        a.i - b.i,
    )
    .map((x) => x.row);
}

/** 규칙 6 고정 문구 */
export function gapText(tag: string, s: Sentence, level: CompanyPick["type"]): string {
  const where = s.page ? `${s.page}쪽 · ${s.section}` : s.section || "항목 없음";
  return `회사 사업에 '${tag}' 역량이 필요하다는 근거(${level}, ${where})가 있지만, 제출한 레포와 자기소개서에서 근거를 찾지 못했습니다.`;
}

/** 수요 근거가 있는 태그가 3개 미만이면 직무 수요 근거 적음 */
export const isLow = (validPickCount: number) => validPickCount < 3;

/**
 * 한 회사의 판정 전체. 사용자가 지운 태그(activeTags 밖)가 붙은 방향·근거는 AI를 다시 부르지 않고 계산에서만 뺀다.
 * directions/evidence는 validateDirections/validateEvidence를 거친 것.
 */
export function analyze(args: {
  directions: CompanyPick[];
  directionCut: Cut[];
  sentences: Map<string, Sentence>;
  evidence: EvidenceItem[];
  activeTags: Set<string>;
  reasons: Record<string, ReasonOutcome | undefined>;
}): { result: Result; candidates: Candidate[]; skipped: number } {
  const dirs = args.directions.filter((d) => args.activeTags.has(d.tag));
  const ev = dedupeEvidence(args.evidence.filter((x) => args.activeTags.has(x.pick.tag)));
  const { candidates, gap } = pair(dirs, args.sentences, ev);
  const result = buildResult({
    candidates,
    gap,
    cut: args.directionCut,
    reasons: args.reasons,
    low: isLow(args.directions.length),
  });
  return { result, candidates, skipped: args.directions.length - dirs.length };
}
