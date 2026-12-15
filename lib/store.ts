"use client";
// 브라우저 localStorage 저장소. 프로필·자기소개서·본인 확인·AI 결과 캐시는 모두 여기에만 둔다 (서버에 저장하지 않음).
import { useCallback, useSyncExternalStore } from "react";
import type { RawNeed, ReasonOutcome } from "./judge";
import type { CompanyView, ListItem } from "./company-view";
import type { Overview } from "./overview";
import type { Weights } from "./score";
import type { RepoInfo } from "./github";
import type { Cut, Evidence, EvidencePick, Sentence, Tag, TagSet } from "./types";

const PREFIX = "em1.";

export type SavedEvidence = {
  tagHash: string;
  evidence: Evidence[]; // 프롬프트 2에 보낸 근거 후보 전체 (원문)
  picks: EvidencePick[]; // 검증을 통과한 근거
  cut: Cut[]; // 검증에서 버린 근거와 사유
  version: string; // 근거 내용 해시 (이유 캐시 키)
  sent: { code: number; readme: number; essay: number; codeTotal: number; readmeTotal: number };
  repos: { full_name: string; team: boolean; files: number; skippedFiles: number; blocks: number; readme: number }[];
  at: string;
};

export type Profile = {
  regions?: string[]; // 희망 지역(시·도 짧은 이름). 비어 있으면 전국
  industries?: string[]; // 희망 업종 묶음(lib/industry.ts). 비어 있으면 전체
  job: string;
  draftTags: Tag[];
  outOfScope: string;
  confirmed: TagSet | null;
  disabled: string[];
  github: { user: string; repos: RepoInfo[]; selected: string[] };
  essay: string;
  saved: SavedEvidence | null;
};

export const EMPTY_PROFILE: Profile = {
  regions: [],
  industries: [],
  job: "",
  draftTags: [],
  outOfScope: "",
  confirmed: null,
  disabled: [],
  github: { user: "", repos: [], selected: [] },
  essay: "",
  saved: null,
};

/**
 * 프롬프트 1 응답 (검증 전 원본). 화면을 그릴 때마다 validateNeeds로 다시 검증한다.
 * v5(RAG)는 검색 결과(retrieved)와 보낸 문장(sentences)을 함께 저장한다 → 태그마다 검색된 번호만 인정.
 */
export type RagHits = { tag: string; hits: { ids: string[]; score: number }[] }[];
export type DirResult = { needs: RawNeed[]; out_of_scope_count: number; retrieved?: RagHits; sentences?: Sentence[] };
export type CompanyRecord = {
  view: CompanyView;
  origin: "pool" | "search";
  tagHash: string;
  failed: Record<number, string>; // 묶음 번호 → 실패 사유
  at: string;
};
/** 마지막 추천: ids = 자동으로 AI 분석한 위쪽 회사, items = 조건에 맞는 회사 전체(관련도 순), weights = 단어 희귀도 */
export type LastRec = {
  type: string;
  regions?: string[];
  industries?: string[];
  ids: string[];
  items?: ListItem[];
  weights?: Weights;
  tagHash: string;
  poolSize: number;
  at: string;
} | null;

export const KEYS = {
  profile: "profile",
  // v4(직무 수요 근거)부터 새 이름: 예전 문장 단위 결과(companies, cache.dir)와 섞이지 않게 한다
  companies: "companies.v4",
  lastRec: "lastRec",
  dirCache: "cache.need",
  reasonCache: "cache.reason",
  checks: "checks",
  overview: "cache.overview",
  quota: "quota",
} as const;

export const EMPTY_OBJ = {} as const;

const listeners = new Set<() => void>();
const mem = new Map<string, unknown>();
let storageFull = false;

function read<T>(key: string, init: T): T {
  if (typeof window === "undefined") return init;
  if (!mem.has(key)) {
    try {
      const raw = window.localStorage.getItem(PREFIX + key);
      mem.set(key, raw ? JSON.parse(raw) : init);
    } catch {
      mem.set(key, init);
    }
  }
  return mem.get(key) as T;
}

export function getItem<T>(key: string, init: T): T {
  return read(key, init);
}

export function setItem<T>(key: string, value: T) {
  mem.set(key, value);
  try {
    window.localStorage.setItem(PREFIX + key, JSON.stringify(value));
    storageFull = false;
  } catch {
    storageFull = true; // 저장 공간 부족: 이번 화면에서는 유지되지만 새로고침하면 사라진다
  }
  listeners.forEach((l) => l());
}

export const isStorageFull = () => storageFull;

function subscribe(l: () => void) {
  listeners.add(l);
  const onStorage = (e: StorageEvent) => {
    if (e.key?.startsWith(PREFIX)) {
      mem.delete(e.key.slice(PREFIX.length));
      l();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(l);
    window.removeEventListener("storage", onStorage);
  };
}

export function usePersisted<T>(key: string, init: T): [T, (v: T | ((prev: T) => T)) => void] {
  const value = useSyncExternalStore(
    subscribe,
    () => read(key, init),
    () => init,
  );
  const set = useCallback(
    (v: T | ((prev: T) => T)) => setItem(key, typeof v === "function" ? (v as (p: T) => T)(read(key, init)) : v),
    [key, init],
  );
  return [value, set];
}

// 캐시 헬퍼
export const dirKey = (companyId: string, chunkIndex: number, tagHash: string) => `${companyId}:${chunkIndex}:${tagHash}`;
/** 프롬프트 1 v5(RAG) 결과 키: v4 결과(dirKey)와 섞이지 않게 따로 둔다 */
export const ragKey = (companyId: string, tagHash: string) => `${companyId}:rag:${tagHash}`;
export const reasonCacheKey = (tagHash: string, evVersion: string, companyId: string, rk: string) => `${tagHash}:${evVersion}:${companyId}:${rk}`;

export function getDir(k: string): DirResult | undefined {
  return (read(KEYS.dirCache, EMPTY_OBJ) as Record<string, DirResult>)[k];
}
export function putDir(k: string, v: DirResult) {
  setItem(KEYS.dirCache, { ...(read(KEYS.dirCache, EMPTY_OBJ) as Record<string, DirResult>), [k]: v });
}
export function getReason(k: string): ReasonOutcome | undefined {
  return (read(KEYS.reasonCache, EMPTY_OBJ) as Record<string, ReasonOutcome>)[k];
}
export function putReason(k: string, v: ReasonOutcome) {
  setItem(KEYS.reasonCache, { ...(read(KEYS.reasonCache, EMPTY_OBJ) as Record<string, ReasonOutcome>), [k]: v });
}

// 회사 사업 정리 캐시 (태그와 무관, 회사·보고서마다)
export const overviewKey = (companyId: string, rcept_no: string) => `${companyId}:${rcept_no}`;
export function getOverview(k: string): Overview | undefined {
  return (read(KEYS.overview, EMPTY_OBJ) as Record<string, Overview>)[k];
}
export function putOverview(k: string, v: Overview) {
  setItem(KEYS.overview, { ...(read(KEYS.overview, EMPTY_OBJ) as Record<string, Overview>), [k]: v });
}

// 직접 분석 한도: 추천 받기가 자동으로 분석하는 위쪽 회사 말고, 사용자가 분석하기·회사 검색으로 고른 회사는 하루에 이만큼만
export const MANUAL_DAILY_MAX = 20;
export type Quota = { day: string; used: number };
export const today = () => new Date().toLocaleDateString("sv-SE"); // YYYY-MM-DD (이 컴퓨터 날짜 기준)
export const quotaUsed = (q: Quota | null) => (q && q.day === today() ? q.used : 0);
export function spendQuota() {
  const q = getItem<Quota | null>(KEYS.quota, null);
  setItem<Quota>(KEYS.quota, { day: today(), used: quotaUsed(q) + 1 });
}
