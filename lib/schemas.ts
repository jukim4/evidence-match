// AI 응답 JSON 스키마 (zod). 형식이 맞지 않으면 1회 재요청, 그래도 틀리면 버린다.
// 12/15 주제 전환: 프롬프트 4(회사 사업 정리)만 남겼다.
import { z } from "zod";

export const OverviewResponse = z.object({
  main: z.array(z.string()).default([]),
  revenue: z.array(z.string()).default([]),
  projects: z.array(z.string()).default([]),
  plans: z.array(z.string()).default([]),
});

// ───── 라우트 입력 검사 (공개 주소에서 아무나 부를 수 있으므로 길이 상한을 둔다) ─────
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
