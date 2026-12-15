"use client";
// 진행 바: 끝난 AI 호출 수만큼 채우고, 호출을 기다리는 동안에는 다음 칸 직전(90%)까지만 천천히 차오른다.
// 남은 시간은 고정 문구 대신 이번에 실제로 걸린 시간(호출당 평균)으로 계산한다.
import { useEffect, useState } from "react";
import type { Step } from "@/lib/flow";

const FIRST_GUESS_MS = 10_000; // 첫 호출이 끝나기 전 한 칸이 차오르는 속도에만 쓴다 (시간으로 표시하지 않음)

function dur(ms: number) {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? `${s}초` : `${Math.ceil(s / 60)}분`;
}

/** 한 단계짜리 진행 (태그 만들기, 근거 고르기, DART 받기 등) */
export function single(msg: string): Step {
  const now = Date.now();
  return { msg, done: 0, total: 1, startedAt: now, doneAt: now };
}

export default function ProgressBar({ step }: { step: Step | null }) {
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (!step) return;
    const id = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(id);
  }, [step]);
  if (!step) return null;

  const { msg, done, total, startedAt, doneAt } = step;
  const since = now > doneAt ? now - doneAt : 0;
  const avg = done > 0 ? (doneAt - startedAt) / done : FIRST_GUESS_MS;
  const creep = done < total ? 0.9 * (1 - Math.exp(-since / avg)) : 0;
  const ratio = total > 0 ? Math.min(1, (done + creep) / total) : 0;

  let info = "";
  if (total > 1) {
    if (done === 0) info = `AI 분석 ${total}번${total >= 4 ? " · 몇 분 걸릴 수 있어요" : ""}`;
    else if (done < total) info = `${done}/${total} 완료 · 남은 시간 약 ${dur(avg * (total - done) - Math.min(since, avg))}`;
  }

  return (
    <div className="pbar" role="progressbar" aria-label={msg} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(ratio * 100)}>
      <div className="pbar-top">
        <span>{msg}…</span>
        {info && <span>{info}</span>}
      </div>
      {total > 0 && (
        <div className="pbar-track">
          <i style={{ width: `${ratio * 100}%` }} />
        </div>
      )}
    </div>
  );
}
