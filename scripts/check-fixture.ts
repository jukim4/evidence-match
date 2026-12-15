/**
 * 정상 2 · 프롬프트 회귀 (SPEC 11절). 실제 Gemini를 부른다 (.env.local의 GEMINI_API_KEY 필요). 사용자가 실행한다.
 *   npm run check:fixture
 *
 * 입력: tests/fixtures (SK하이닉스 묶음 1, 마케팅 태그, 가상 지원자). 화면·배포본에는 쓰지 않는다.
 * 12/15: 프롬프트 1을 같은 문장(묶음 1)에 세 가지로 돌려 비교한다.
 *   v4          묶음 1 문장 전체를 보내고 AI가 근거를 찾는다 (바꾸기 전)
 *   v5 태그별    덩어리 임베딩 → 태그마다 따로 가까운 덩어리 3개 → AI는 판단만 (프롬프트 1 v5.1)
 *   v5 겹침 없이 같은 검색, 다른 태그가 이미 고른 덩어리는 건너뛰고 다음 순위
 *   두 v5 모두 내용 없는 덩어리를 건너뛰고, 덩어리마다 항목 이름과 앞 문장(문맥)을 붙인다.
 *   프롬프트 2는 한 번, 프롬프트 3(v3)은 세 결과에 각각 1번 → 차이는 프롬프트 1에서만 난다.
 * 기준 (12/15 사용자 결정, v5마다 판정. 이유는 개발기록 13단계):
 *   1) S-44가 지역·글로벌 현지화 근거로 선택됨
 *   2) S-63, S-34, S-53, S-48은 근거로 쓰지 않음
 *   3) v5가 찾은 수요 근거 태그 수가 v4 이상
 *   4) 검색 결과 밖 번호 0개, 인용 단어 전부 일치
 * 결과는 화면에 출력하고 tests/results/check-fixture-<시각>.json에도 저장한다.
 */
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { callJson, embedModel, embedTexts, withRateWait } from "../lib/gemini";
import { analyze, reasonKey, validateEvidence, validateNeeds, validateReasons, type Candidate, type EvidenceItem, type ReasonOutcome } from "../lib/judge";
import { codeBlocks, essaySentences } from "../lib/preprocess";
import { directionsPrompt, evidencePrompt, needsRagPrompt, reasonsPrompt } from "../lib/prompts";
import { allowedIds, EMBED_DIM, normalize, passagesOf, passageText, ragGroups, retrieve, tagQuery, toInt8, TOP_K, type TagHits } from "../lib/rag";
import { DirectionsResponse, EvidenceResponse, ReasonBatchResponse } from "../lib/schemas";
import type { CompanyPick, Cut, Evidence, Sentence } from "../lib/types";
import { loadEnv } from "./env";

const ROOT = join(__dirname, "..");
const FIX = join(ROOT, "tests", "fixtures");
const read = (p: string) => JSON.parse(readFileSync(join(FIX, p), "utf-8"));

function repoFiles(dir: string) {
  const out: { path: string; content: string }[] = [];
  const walk = (d: string, rel: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      const r = rel ? `${rel}/${f}` : f;
      if (statSync(p).isDirectory()) walk(p, r);
      else out.push({ path: r, content: readFileSync(p, "utf-8") });
    }
  };
  walk(dir, "");
  return out;
}

function must<T>(r: { ok: true; data: T } | { ok: false; message: string }, what: string): T {
  if (!r.ok) throw new Error(`${what}: ${r.message}`);
  return r.data;
}

const BANNED = ["S-63", "S-34", "S-53", "S-48"];
const LOCAL_TAG = "지역·글로벌 현지화";
type Dirs = { picks: CompanyPick[]; cut: Cut[] };

async function main() {
  loadEnv(ROOT);
  if (!process.env.GEMINI_API_KEY) {
    console.error("[중단] .env.local에 GEMINI_API_KEY를 넣어 주세요.");
    process.exit(1);
  }
  process.chdir(ROOT);
  const tags = read("tags_marketing.json");
  const ts = { job: tags.job, tags: tags.tags, out_of_scope: { definition: tags.out_of_scope.definition } };
  const tagNames: string[] = tags.tags.map((t: { name: string }) => t.name);
  const sk = read("companies/sk_hynix.json");
  const byId = new Map<string, Sentence>(sk.sentences.map((s: Sentence) => [s.id, s]));
  const chunk: Sentence[] = sk.chunks[0].map((id: string) => byId.get(id)!);
  const chunkById = new Map(chunk.map((s) => [s.id, s]));
  const show = (d: Dirs) => {
    d.picks.forEach((x) => console.log(`  ${x.tag} [${x.type}] ${x.ids.map((id) => `${id} :: ${byId.get(id)?.text.slice(0, 40)}`).join(" / ")}`));
    d.cut.forEach((c) => console.log(`  (버림) ${c.what} · ${c.why}`));
  };

  console.log(`모델: ${process.env.GEMINI_MODEL || "gemini-3.5-flash"} · 임베딩 ${embedModel()} ${EMBED_DIM}차원`);

  // ── 프롬프트 1 v4 (바꾸기 전): 묶음 1 전체 ──
  const p4 = directionsPrompt(ts, chunk);
  console.log(`\n[프롬프트 1 v4] SK하이닉스 묶음 1 (${chunk.length}문장, 입력 ${p4.length.toLocaleString()}자)`);
  const r4 = must(await withRateWait(() => callJson(p4, DirectionsResponse)), "프롬프트 1 v4");
  const v4: Dirs = validateNeeds(r4.needs, chunk.map((s) => s.id), tagNames);
  show(v4);

  // ── 임베딩 (한 번): 묶음 1 덩어리(RETRIEVAL_DOCUMENT), 태그 검색 문장(RETRIEVAL_QUERY, 희망 직무 줄 없음) ──
  const ps = passagesOf(chunk);
  const docVecs = must(
    await withRateWait(() => embedTexts(ps.map((p) => passageText(p, chunkById)), "RETRIEVAL_DOCUMENT", EMBED_DIM)),
    "임베딩(문장 덩어리)",
  ).map(toInt8);
  const data = new Int8Array(docVecs.length * EMBED_DIM);
  docVecs.forEach((v, i) => data.set(v, i * EMBED_DIM));
  const qVecs = must(
    await withRateWait(() => embedTexts(tags.tags.map((t: { name: string; definition: string; company_terms: string[] }) => tagQuery(t)), "RETRIEVAL_QUERY", EMBED_DIM)),
    "임베딩(태그 검색 문장)",
  );
  const queries = tagNames.map((tag, i) => ({ tag, vec: normalize(qVecs[i]) }));
  const index = { passages: ps, data, dim: EMBED_DIM };

  // ── 프롬프트 1 v5.1: 태그별 / 겹침 없이 ──
  async function runV5(label: string, exclusive: boolean) {
    const hits: TagHits[] = retrieve(index, queries, TOP_K, { byId: chunkById, exclusive });
    const groups = ragGroups(hits, chunk);
    const prompt = needsRagPrompt(ts, groups);
    const sent = new Set(groups.flatMap((g) => g.blocks.flatMap((b) => b.sentences.map((s) => s.id))));
    console.log(`\n[프롬프트 1 v5.1 · ${label}] 덩어리 ${ps.length}개 중 태그마다 ${TOP_K}개 → 보낸 문장 ${sent.size}개 (입력 ${prompt.length.toLocaleString()}자)`);
    for (const h of hits) console.log(`  검색 ${h.tag}: ${h.hits.map((x) => `${x.ids.join("·")}(${x.score})`).join(", ")}`);
    const r = must(await withRateWait(() => callJson(prompt, DirectionsResponse)), `프롬프트 1 v5 ${label}`);
    const dirs: Dirs = validateNeeds(r.needs, sent, tagNames, allowedIds(hits));
    show(dirs);
    return { label, hits, prompt, sent, dirs };
  }
  const a5 = await runV5("태그별", false);
  const b5 = await runV5("겹침 없이", true);

  // ── 프롬프트 2: 가상 지원자 근거 (한 번) ──
  console.log("\n[프롬프트 2] 가상 지원자 근거");
  const reposDir = join(FIX, "applicant", "repos");
  const blocks: ReturnType<typeof codeBlocks>["blocks"] = [];
  const readme: ReturnType<typeof codeBlocks>["readme"] = [];
  for (const r of readdirSync(reposDir).sort()) {
    const o = codeBlocks(r, repoFiles(join(reposDir, r)));
    blocks.push(...o.blocks);
    readme.push(...o.readme);
  }
  const essay = essaySentences(readFileSync(join(FIX, "applicant", "자기소개서.txt"), "utf-8"));
  const evidence: Evidence[] = [...blocks, ...readme, ...essay];
  const p2 = must(await withRateWait(() => callJson(evidencePrompt(ts, blocks, readme, essay), EvidenceResponse)), "프롬프트 2");
  const ev = validateEvidence(p2.picks, evidence, tagNames);
  const quoteOk = p2.picks.filter((x) => !ev.cut.some((c) => c.what.includes(x.id) && c.why === "인용 단어 불일치")).length;
  const quoteAll = quoteOk === p2.picks.length;
  for (const x of ev.picks) console.log(`  ${x.id} ${x.tag} ${JSON.stringify(x.quote_words)}`);
  for (const c of ev.cut) console.log(`  (버림) ${c.what} · ${c.why}`);
  const evById = new Map(evidence.map((e) => [e.id, e]));
  const items: EvidenceItem[] = ev.picks.map((pick) => ({ pick, evidence: evById.get(pick.id)! }));

  // ── 프롬프트 3 v3 (회사당 1번) + 판정 ──
  async function judge(label: string, dirs: Dirs) {
    const first = analyze({ directions: dirs.picks, directionCut: dirs.cut, sentences: byId, evidence: items, activeTags: new Set(tagNames), reasons: {} });
    const reasons: Record<string, ReasonOutcome> = {};
    if (first.candidates.length) {
      const r = await withRateWait(() =>
        callJson(
          reasonsPrompt(
            tags.job,
            first.candidates.map((c: Candidate) => ({
              tag: c.direction.tag,
              company: c.sentence,
              evidence: { id: c.evidence.id, kind: c.evidence.kind, text: c.evidence.kind === "코드" ? c.evidence.code : c.evidence.text },
              quote_words: c.pick.quote_words,
            })),
          ),
          ReasonBatchResponse,
        ),
      );
      const out = r.ok ? validateReasons(r.data.items, first.candidates.length) : first.candidates.map(() => ({ failed: true }) as const);
      first.candidates.forEach((c, i) => (reasons[reasonKey(c)] = out[i]));
    }
    console.log(`\n[프롬프트 3 v3 · ${label}] 맞는 점 후보 ${first.candidates.length}건 (AI ${first.candidates.length ? 1 : 0}번)`);
    for (const c of first.candidates) console.log(`  ${c.sentence.id} ↔ ${c.evidence.id}: ${JSON.stringify(reasons[reasonKey(c)])}`);
    return analyze({ directions: dirs.picks, directionCut: dirs.cut, sentences: byId, evidence: items, activeTags: new Set(tagNames), reasons }).result;
  }

  const summarize = async (label: string, dirs: Dirs, inputChars: number, sentCount: number) => {
    const result = await judge(label, dirs);
    const ids = dirs.picks.flatMap((d) => d.ids);
    return {
      label,
      inputChars,
      sentSentences: sentCount,
      needTags: dirs.picks.length,
      direct: dirs.picks.filter((x) => x.type === "직접").length,
      indirect: dirs.picks.filter((x) => x.type === "간접").length,
      s44Local: !!dirs.picks.find((d) => d.tag === LOCAL_TAG)?.ids.includes("S-44"),
      banned: BANNED.filter((b) => ids.includes(b)),
      outOfSearch: dirs.cut.filter((c) => c.why === "검색 결과 밖 번호").length,
      needs: dirs.picks.map((x) => ({ tag: x.tag, level: x.type, ids: x.ids, text: x.ids.map((id) => byId.get(id)?.text) })),
      cut: dirs.cut,
      fit: result.fit.map((m) => ({ company: m.sentence.id, evidence: m.evidence.id, tag: m.direction.tag, reason: m.reason })),
      gap: result.gap.map((g) => ({ tag: g.direction.tag, level: g.direction.type, id: g.direction.id })),
      resultCut: result.cut,
      ratio: `${result.fit.length} / ${result.total}`,
    };
  };
  const s4 = await summarize("v4", v4, p4.length, chunk.length);
  const sa = await summarize("v5 태그별", a5.dirs, a5.prompt.length, a5.sent.size);
  const sb = await summarize("v5 겹침 없이", b5.dirs, b5.prompt.length, b5.sent.size);
  const checks = (x: typeof sa) => ({
    "1) S-44 → 지역·글로벌 현지화": x.s44Local,
    "2) S-63·S-34·S-53·S-48 미사용": x.banned.length === 0,
    "3) 수요 근거 태그 수 ≥ v4": x.needTags >= s4.needTags,
    "4) 검색 결과 밖 번호 0개·인용 단어 전부 일치": x.outOfSearch === 0 && quoteAll,
  });
  const ca = checks(sa);
  const cb = checks(sb);

  const all = [s4, sa, sb];
  const W = 26;
  const line = (name: string, vals: unknown[]) => console.log(name.padEnd(W) + vals.map((v) => String(v).padEnd(16)).join(""));
  console.log("\n===== 비교 (같은 묶음 1, 같은 지원자 근거) =====");
  line("", all.map((x) => x.label));
  line("AI에 보낸 문장", all.map((x) => x.sentSentences));
  line("프롬프트 1 입력 글자 수", all.map((x) => x.inputChars.toLocaleString()));
  line("수요 근거 있는 태그", all.map((x) => x.needTags));
  line("  직접 / 간접", all.map((x) => `${x.direct} / ${x.indirect}`));
  line("S-44 → 현지화", all.map((x) => (x.s44Local ? "예" : "아니오")));
  line("금지 번호 사용", all.map((x) => x.banned.join("·") || "없음"));
  line("버린 번호", all.map((x) => x.cut.length));
  line("일치도", all.map((x) => x.ratio));
  console.log("\n태그별 근거 (v4 | v5 태그별 | v5 겹침 없이)");
  for (const t of tagNames) {
    const cell = (x: typeof s4) => {
      const n = x.needs.find((y) => y.tag === t);
      return n ? `${n.level} ${n.ids.join("·")}` : "-";
    };
    if (all.some((x) => x.needs.some((y) => y.tag === t))) console.log(`  ${t}: ${all.map(cell).join(" | ")}`);
  }

  console.log(`\n===== 기준 (인용 단어 ${quoteOk} / ${p2.picks.length}) =====`);
  line("", ["v5 태그별", "v5 겹침 없이"]);
  for (const k of Object.keys(ca) as (keyof typeof ca)[]) line(k, [ca[k] ? "통과" : "실패", cb[k] ? "통과" : "실패"]);
  const passA = Object.values(ca).every(Boolean);
  const passB = Object.values(cb).every(Boolean);
  line("전체", [passA ? "통과" : "실패", passB ? "통과" : "실패"]);

  const dir = join(ROOT, "tests", "results");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `check-fixture-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(
    file,
    JSON.stringify(
      {
        at: new Date().toISOString(),
        model: process.env.GEMINI_MODEL || "gemini-3.5-flash",
        embedModel: embedModel(),
        passages: ps.length,
        retrieved: { 태그별: a5.hits, 겹침없이: b5.hits },
        prompts: { v5태그별: a5.prompt, v5겹침없이: b5.prompt },
        v4: s4,
        v5태그별: sa,
        v5겹침없이: sb,
        checks: { v5태그별: ca, v5겹침없이: cb, pass: { v5태그별: passA, v5겹침없이: passB } },
        quote: `${quoteOk} / ${p2.picks.length}`,
      },
      null,
      2,
    ),
  );
  console.log(`\n저장: ${file}`);
}

main().catch((e) => {
  console.error("\n[중단]", e instanceof Error ? e.message : e);
  process.exit(1);
});
