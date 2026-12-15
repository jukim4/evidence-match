import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  // 서버 라우트가 읽는 파일(프롬프트 원문, 후보 풀)을 배포 묶음에 포함
  outputFileTracingIncludes: {
    "/api/**/*": ["./prompts/**/*", "./data/**/*"],
  },
};

export default nextConfig;
