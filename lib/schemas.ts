// AI 응답 JSON 스키마 (zod). 형식이 맞지 않으면 1회 재요청, 그래도 틀리면 버린다(SPEC 8절 규칙 1).
import { z } from "zod";

export const TagsResponse = z.object({
  job: z.string(),
  tags: z
    .array(
      z.object({
        name: z.string().min(1),
        definition: z.string(),
        company_terms: z.array(z.string()),
        applicant_terms: z.array(z.string()),
      }),
    )
    .min(1),
  out_of_scope: z.object({ name: z.string(), definition: z.string() }),
});

/** 프롬프트 1 v4: 태그마다 직무 수요 근거 (근거 없는 태그는 빠진다) */
export const DirectionsResponse = z.object({
  needs: z
    .array(
      z.object({
        tag: z.string(),
        level: z.enum(["직접", "간접"]),
        ids: z.array(z.string()).default([]),
      }),
    )
    .default([]),
  out_of_scope_count: z.number().int().min(0).default(0),
});

export const EvidenceResponse = z.object({
  picks: z.array(z.object({ id: z.string(), tag: z.string(), quote_words: z.array(z.string()) })),
});

export const ReasonResponse = z.union([
  z.object({ weak: z.literal(true) }),
  z.object({ reason: z.string().min(1) }),
]);

/** 프롬프트 3 v3: 항목마다 이유 또는 weak. 빠진 항목·빈 이유는 코드(validateReasons)가 "이유를 받지 못함"으로 둔다 */
export const ReasonBatchResponse = z.object({
  items: z.array(z.object({ pair: z.string(), reason: z.string().optional(), weak: z.boolean().optional() })),
});
export type ReasonBatchResponse = z.infer<typeof ReasonBatchResponse>;

export const OverviewResponse = z.object({
  main: z.array(z.string()).default([]),
  revenue: z.array(z.string()).default([]),
  projects: z.array(z.string()).default([]),
  plans: z.array(z.string()).default([]),
});

export type TagsResponse = z.infer<typeof TagsResponse>;
export type DirectionsResponse = z.infer<typeof DirectionsResponse>;
export type EvidenceResponse = z.infer<typeof EvidenceResponse>;
export type ReasonResponse = z.infer<typeof ReasonResponse>;

// ───── 라우트 입력 검사 (공개 주소에서 아무나 부를 수 있으므로 길이 상한을 둔다) ─────
// company_terms는 프롬프트 1 v5의 검색 문장(lib/rag.ts tagQuery)에만 쓴다. 프롬프트에는 넣지 않는다.
const TagIn = z.object({ name: z.string().min(1).max(40), definition: z.string().max(300), company_terms: z.array(z.string().max(60)).max(10).optional() });
export const TagSetIn = z.object({
  job: z.string().min(1).max(200),
  tags: z.array(TagIn).min(1).max(20),
  out_of_scope: z.object({ definition: z.string().max(300) }),
});

export const TagsRequest = z.object({ job: z.string().trim().min(1).max(200) });

export const DirectionsRequest = z.object({
  tagSet: TagSetIn,
  sentences: z
    .array(z.object({ id: z.string().max(20), page: z.number(), section: z.string().max(200), text: z.string().max(2000) }))
    .min(1)
    .max(600),
});

export const EvidenceRequest = z.object({
  tagSet: TagSetIn,
  code: z.array(z.object({ id: z.string().max(400), code: z.string().max(8000) })).max(120),
  readme: z.array(z.object({ id: z.string().max(400), text: z.string().max(2000) })).max(300),
  essay: z.array(z.object({ id: z.string().max(20), text: z.string().max(2000) })).max(200),
});

export const REASON_PAIRS_MAX = 20;
const ReasonPairIn = z.object({
  tag: z.string().min(1).max(40),
  company: z.object({ id: z.string().max(20), page: z.number(), section: z.string().max(200), text: z.string().max(2000) }),
  evidence: z.object({ id: z.string().max(400), kind: z.enum(["코드", "README", "자기소개서"]), text: z.string().max(8000) }),
  quote_words: z.array(z.string().max(100)).max(5),
});
export const ReasonRequest = z.object({
  job: z.string().min(1).max(200),
  pairs: z.array(ReasonPairIn).min(1).max(REASON_PAIRS_MAX),
});

/** 프롬프트 1 v5: 후보 풀 회사 id만 받는다 (문장과 임베딩은 서버가 저장본에서 읽는다) */
export const NeedsRagRequest = z.object({
  tagSet: TagSetIn,
  companyId: z.string().regex(/^dart-\d{8}$/),
});

/** 프롬프트 4: 후보 풀 회사는 companyId만, 회사 검색으로 DART에서 가져온 회사는 이름과 문장을 보낸다 */
export const OverviewRequest = z.union([
  z.object({ companyId: z.string().regex(/^dart-\d{8}$/) }),
  z.object({
    name: z.string().min(1).max(100),
    total: z.number().int().min(0),
    sentences: z
      .array(z.object({ id: z.string().max(20), page: z.number(), section: z.string().max(200), text: z.string().max(2000) }))
      .min(1)
      .max(600),
  }),
]);
