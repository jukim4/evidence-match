import type { NextConfig } from "next";

// 매출 성장 화면 API(lib/growth.ts)가 fs로 읽는 파일 (12/18 배포 점검). lib/growth.ts는 fs 호출을 자동 추적에서 빼므로(turbopackIgnore) 여기 적은 파일만 들어간다.
const GROWTH_FILES = [
  "./data/features-q1.json",
  "./data/card-q1.json", // 회사 카드 표시용 (1분기 매출, 업종 비교 회사)
  "./data/financials/dart-*.json",
  "./data/model/tree-q1x.json", // 화면 예측·성적 (시험한 모델)
  "./data/model/tree.json", // 성적 줄 "연간만"
  "./data/model/tree-q1.json", // 성적 줄 "1분기"
  "./data/model/model-eval-q1x.json", // 시험 성적 표
  "./data/model/rolling-q1x-bands.json", // 세 칸 옆 롤링 실제 성장 비율
];

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  outputFileTracingIncludes: {
    "/api/growth": GROWTH_FILES,
    "/api/growth/company": GROWTH_FILES,
  },
};

export default nextConfig;
