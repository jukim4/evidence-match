// 추천 목록 (AI 호출 없음): 조건(구분·지역·업종)에 맞는 후보 풀 회사를 전부 관련도 순으로 돌려주고,
// 관련도가 있는 위쪽 8곳은 AI 분석에 쓸 묶음 2개(문장 포함)를 함께 돌려준다.
// 관련도 = 태그 표현을 단어로 나눠 센 횟수 × 단어 희귀도 (lib/score.ts)
import { z } from "zod";
import { viewOf, type ListItem } from "@/lib/company-view";
import { inRegions } from "@/lib/format";
import { inIndustries, INDUSTRY_LABELS } from "@/lib/industry";
import { poolChunkTexts, poolDocWithRag, poolIndex } from "@/lib/pool";
import { SIDO_SHORT } from "@/lib/region";
import { CHUNKS_PER_COMPANY, companyScore, idfWeights, termWords, TOP_COMPANIES, type Weights } from "@/lib/score";
import { COMPANY_TYPES } from "@/lib/types";

const Body = z.object({
  terms: z.array(z.string().max(40)).max(300),
  type: z.enum(["전체", ...COMPANY_TYPES] as [string, ...string[]]),
  regions: z.array(z.enum(SIDO_SHORT as [string, ...string[]])).max(SIDO_SHORT.length).default([]),
  industries: z.array(z.enum(INDUSTRY_LABELS as [string, ...string[]])).max(INDUSTRY_LABELS.length).default([]),
});

// 희귀도는 후보 풀 전체(조건과 무관)로 계산해 같은 단어는 언제나 같은 무게를 갖게 한다. 같은 단어 목록이면 다시 쓰기.
const idfCache = new Map<string, Weights>();

export async function POST(req: Request) {
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ ok: false, error: "input", message: "요청 형식이 올바르지 않습니다." }, { status: 400 });
  const index = await poolIndex();
  if (!index.length)
    return Response.json({ ok: false, error: "pool_empty", message: "후보 풀이 비어 있습니다. 배포 전에 npm run build-pool을 실행해야 합니다." }, { status: 503 });
  const texts = await poolChunkTexts();
  if (!texts.size)
    return Response.json(
      { ok: false, error: "pool_text", message: "후보 풀 검색 파일(data/pool-text.json.gz)을 읽지 못했습니다. npm run build-pool -- --offline으로 다시 만들어 주세요." },
      { status: 503 },
    );

  const { terms, type, regions, industries } = body.data;
  const words = termWords(terms);
  const key = words.join("|");
  let weights = idfCache.get(key);
  if (!weights) {
    weights = idfWeights(
      index.map((e) => texts.get(e.companyId) || []),
      words,
    );
    if (idfCache.size > 50) idfCache.clear();
    idfCache.set(key, weights);
  }

  const entries = index.filter((e) => (type === "전체" || e.type === type) && inRegions(e.region, regions) && inIndustries(e.induty_code, industries));
  const items: ListItem[] = entries
    .map((e) => ({
      companyId: e.companyId,
      name: e.name,
      type: e.type,
      region: e.region ?? null,
      scale: e.scale,
      induty_code: e.induty_code,
      score: companyScore(texts.get(e.companyId) || [], words, weights, CHUNKS_PER_COMPANY),
    }))
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, "ko"));
  const top = items.filter((x) => x.score > 0).slice(0, TOP_COMPANIES);
  const companies = await Promise.all(top.map(async (x) => viewOf(await poolDocWithRag(x.companyId), terms, weights)));
  return Response.json({ ok: true, data: { poolSize: entries.length, weights, items, companies } });
}
