"use client";
// 브라우저 localStorage 저장소. 서버에 저장하지 않는다.
// 12/15 주제 전환: 지원자 프로필·AI 판정 캐시·직접 분석 한도는 지웠다. 관심 회사(Must 6)는 회사 번호 목록으로 저장한다.
import { useCallback, useSyncExternalStore } from "react";
import type { Overview } from "./overview";

const PREFIX = "em2."; // 주제 전환 전 저장값(em1.)과 섞이지 않게

export const KEYS = {
  overview: "cache.overview",
  watch: "watch", // 관심 회사: companyId 배열
} as const;

export const EMPTY_OBJ = {} as const;
export const EMPTY_IDS: string[] = [];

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

// 회사 사업 정리 캐시 (태그와 무관, 회사·보고서마다)
export const overviewKey = (companyId: string, rcept_no: string) => `${companyId}:${rcept_no}`;
export function getOverview(k: string): Overview | undefined {
  return (read(KEYS.overview, EMPTY_OBJ) as Record<string, Overview>)[k];
}
export function putOverview(k: string, v: Overview) {
  setItem(KEYS.overview, { ...(read(KEYS.overview, EMPTY_OBJ) as Record<string, Overview>), [k]: v });
}
