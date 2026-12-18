// 후보 풀 형식 (scripts/build-pool.ts가 만든 data/pool.json). 수집 스크립트(build-financials, build-quarterly)가 회사 목록으로 쓴다.
// 12/18 정리: 주제 전환 전의 회사 문서 읽기·1차 거르기·RAG 색인 함수는 지웠다 (git 태그 before-pivot에 있음).
import { join } from "node:path";
import type { CompanyScale, CompanyType, Region } from "./types";

export type PoolEntry = {
  companyId: string;
  name: string;
  type: CompanyType;
  typeBasis: string;
  scale?: CompanyScale;
  region?: Region | null;
  adres?: string;
  induty_code: string;
  report_nm: string;
  rcept_no: string;
  sentences: number;
  chunks: number;
};

/** build-pool이 회사 문서(gz)를 쓰는 경로 */
export function docPath(dir: string, companyId: string) {
  return join(dir, "companies", `${companyId}.json.gz`);
}
