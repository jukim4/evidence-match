// 프롬프트 1 v5 (RAG): 후보 풀 회사 1곳 → 코드가 태그마다 임베딩으로 문장을 찾고, Gemini는 그 문장이 수요 근거인지만 판단한다.
// 색인(data/embeddings/<id>.bin)이 없거나 보고서가 바뀌었으면 409 no_index → 화면은 v4(프롬프트 1 v4)로 처리한다.
import { callJson, toResponse } from "@/lib/gemini";
import { poolDoc, poolEmbedding, poolIndex } from "@/lib/pool";
import { needsRagPrompt } from "@/lib/prompts";
import { RAG_EXCLUSIVE, ragGroups, retrieve, TOP_K } from "@/lib/rag";
import { queryVectors } from "@/lib/rag-server";
import { DirectionsResponse, NeedsRagRequest } from "@/lib/schemas";

export async function POST(req: Request) {
  const body = NeedsRagRequest.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ ok: false, error: "input", message: "요청 형식이 올바르지 않습니다." }, { status: 400 });
  const { tagSet, companyId } = body.data;
  if (!(await poolIndex()).some((e) => e.companyId === companyId))
    return Response.json({ ok: false, error: "not_found", message: "후보 풀에 없는 회사입니다." }, { status: 404 });
  const doc = await poolDoc(companyId);
  const index = await poolEmbedding(companyId, doc.source.rcept_no, doc.sentences.length);
  if (!index) return Response.json({ ok: false, error: "no_index", message: "이 회사는 아직 검색 색인이 없습니다." }, { status: 409 });

  const q = await queryVectors(tagSet.tags, index.dim);
  if (!q.ok) return toResponse(q);
  const byId = new Map(doc.sentences.map((s) => [s.id, s]));
  // 내용 없는 덩어리는 건너뛰고, 번호에서도 내용 없는 문장(표 안내·각주 목록)을 뺀다
  const hits = retrieve(index, q.data, TOP_K, { byId, exclusive: RAG_EXCLUSIVE });
  const groups = ragGroups(hits, doc.sentences);
  const r = await callJson(needsRagPrompt(tagSet, groups), DirectionsResponse);
  if (!r.ok) return toResponse(r);
  const used = new Set(groups.flatMap((g) => g.blocks.flatMap((b) => b.sentences.map((s) => s.id))));
  return Response.json({
    ok: true,
    data: {
      needs: r.data.needs,
      out_of_scope_count: r.data.out_of_scope_count,
      // 화면 검증(validateNeeds의 allowed)과 "분석한 문장 보기"에 쓴다
      retrieved: hits.map((h) => ({ tag: h.tag, hits: h.hits.map((x) => ({ ids: x.ids, score: x.score })) })),
      sentences: doc.sentences.filter((s) => used.has(s.id)),
    },
  });
}
