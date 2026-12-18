// 화면 표기 (카드와 /method 공통)
import { won } from "@/lib/format";

export const DISCLAIMER = "DART 공시 기준 정보이며 투자 권유가 아닙니다";
export const NUMBERS_NOTE = "숫자는 DART 사업보고서·분기보고서 주요계정의 정정 반영 숫자(시점은 최초 제출일 기준)입니다.";

export const pct = (v: number | null | undefined, d = 1) => (v === null || v === undefined ? "없음" : `${(v * 100).toFixed(d)}%`);
export const pp = (v: number | null | undefined) => (v === null || v === undefined ? "없음" : `${v > 0 ? "+" : ""}${(v * 100).toFixed(1)}%p`);
/** 부호 붙인 증가율: +34.2% / −18.4% */
export const signed = (v: number | null | undefined) => (v === null || v === undefined ? "없음" : `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v * 100).toFixed(1)}%`);
export const date = (s: string | null | undefined) => (s && s.length === 8 ? `${s.slice(0, 4)}.${s.slice(4, 6)}.${s.slice(6)}` : "없음");
export const money = (v: number | null | undefined) => (v === null || v === undefined ? "없음" : won(v));
/** McNemar p 표기: 0.001 미만은 "p<0.001" */
export const pText = (p: number) => (p < 0.001 ? "p<0.001" : `p=${p.toFixed(3)}`);
export const dartLink = (rcept_no: string) => `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${rcept_no}`;
