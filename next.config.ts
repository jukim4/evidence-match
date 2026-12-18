import type { NextConfig } from "next";

// 매출 성장 화면 API(lib/growth.ts)가 fs로 읽는 파일 (12/18 배포 점검). 경로를 process.cwd()로 만들어 자동 추적이 안 되므로 직접 넣는다.
// 가짜 데이터(data/mock/)는 실제 데이터가 없을 때만 쓰므로 넣지 않는다.
const GROWTH_FILES = [
  "./data/features-q1.json",
  "./data/financials/dart-*.json",
  "./data/model/tree-q1x.json", // 화면 예측·성적 (시험한 모델)
  "./data/model/tree.json", // 성적 줄 "연간만"
  "./data/model/tree-q1.json", // 성적 줄 "1분기"
  "./data/model/model-eval-q1x.json", // 시험 성적 표
  "./data/model/rolling-q1x-bands.json", // 세 칸 옆 롤링 실제 성장 비율
];
// 주제 전환 전 라우트(회사 검색·DART 문서·회사 사업 정리)는 기존 규칙 그대로 (프롬프트 원문, 후보 풀)
const OLD_FILES = ["./prompts/**/*", "./data/**/*"];

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  outputFileTracingIncludes: {
    "/api/growth": GROWTH_FILES,
    "/api/growth/company": GROWTH_FILES,
    "/api/companies/**/*": OLD_FILES,
    "/api/dart/**/*": OLD_FILES,
    "/api/llm/**/*": OLD_FILES,
  },
};

export default nextConfig;
