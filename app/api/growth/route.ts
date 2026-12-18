// 전체 회사 요약 (예측·예외·거르기용 값)과 모델 시험 성적. DART·Gemini를 부르지 않는다 (저장된 파일만 읽음).
import { connection } from "next/server";
import { growthData } from "@/lib/growth";

export async function GET() {
  await connection(); // 요청마다 파일을 다시 확인 (수집·학습 후 서버를 다시 켜지 않아도 반영)
  try {
    return Response.json({ ok: true, data: growthData() });
  } catch (e) {
    return Response.json({ ok: false, error: "data", message: e instanceof Error ? e.message : "데이터를 읽지 못했습니다." }, { status: 500 });
  }
}
