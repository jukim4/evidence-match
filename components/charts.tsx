"use client";
// 회사 카드 차트 (SVG, 라이브러리 없음). 규칙: 축 하나, 얇은 막대(바닥에서 4px 둥근 끝), 2px 선, 마우스·키보드 툴팁,
// 계열이 둘이면 범례 + 선 끝 직접 이름표, 표로 보기는 카드에서 따로 둔다.
// 색: 계열 1 #257de0, 계열 2 #f47230 (dataviz 검증기 통과, 주황은 흰 바탕 대비 2.88이라 이름표·표를 함께 둔다).
import { useId, useState } from "react";

export const SERIES = ["#257de0", "#f47230"] as const;
const W = 640;
const PAD = { l: 56, r: 16, t: 12, b: 28 };

function niceTicks(min: number, max: number, count = 4): number[] {
  if (min === max) {
    const d = Math.abs(min) || 1;
    min -= d;
    max += d;
  }
  const raw = (max - min) / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || raw;
  const out: number[] = [];
  for (let v = Math.floor(min / step) * step; v <= max + step * 1e-9; v += step) out.push(Number(v.toPrecision(12)));
  if (out[out.length - 1] < max) out.push(out[out.length - 1] + step);
  return out;
}

function Tip({ x, children }: { x: number; children: React.ReactNode }) {
  const left = (x / W) * 100;
  return (
    <div className="vz-tip" role="status" style={left > 60 ? { right: `${100 - left + 2}%` } : { left: `${left + 2}%` }}>
      {children}
    </div>
  );
}

/** 계열 하나 막대 (음수는 0 아래로). 값이 없는 해는 "없음" 표시 */
export function BarChart({ data, format, label, height = 200 }: { data: { x: string; y: number | null }[]; format: (v: number) => string; label: string; height?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const vals = data.map((d) => d.y).filter((v): v is number => v !== null);
  if (!vals.length) return <p className="muted">표시할 숫자가 없습니다.</p>;
  const ticks = niceTicks(Math.min(0, ...vals), Math.max(0, ...vals));
  const lo = ticks[0];
  const hi = ticks[ticks.length - 1];
  const H = height;
  const y = (v: number) => PAD.t + ((hi - v) / (hi - lo)) * (H - PAD.t - PAD.b);
  const band = (W - PAD.l - PAD.r) / data.length;
  const bw = Math.min(28, band * 0.5);
  const y0 = y(0);
  return (
    <div className="vz" onPointerLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} className={t === 0 ? "vz-zero" : "vz-grid"} />
            <text x={PAD.l - 8} y={y(t)} className="vz-ax" textAnchor="end" dominantBaseline="middle">
              {format(t)}
            </text>
          </g>
        ))}
        {data.map((d, i) => {
          const cx = PAD.l + band * (i + 0.5);
          const on = hover === i;
          let bar = null;
          if (d.y !== null && d.y !== 0) {
            const top = Math.min(y(d.y), y0);
            const h = Math.abs(y(d.y) - y0);
            const r = Math.min(4, h, bw / 2);
            const x0 = cx - bw / 2;
            // 바닥(0)에 붙은 쪽은 각지게, 끝 쪽만 둥글게
            const path =
              d.y > 0
                ? `M${x0},${y0} V${top + r} Q${x0},${top} ${x0 + r},${top} H${x0 + bw - r} Q${x0 + bw},${top} ${x0 + bw},${top + r} V${y0} Z`
                : `M${x0},${y0} V${y0 + h - r} Q${x0},${y0 + h} ${x0 + r},${y0 + h} H${x0 + bw - r} Q${x0 + bw},${y0 + h} ${x0 + bw},${y0 + h - r} V${y0} Z`;
            bar = <path d={path} fill={SERIES[0]} opacity={hover === null || on ? 1 : 0.55} />;
          }
          return (
            <g key={d.x}>
              {bar}
              {d.y === null && (
                <text x={cx} y={y0 - 6} className="vz-ax" textAnchor="middle">
                  없음
                </text>
              )}
              <text x={cx} y={H - 8} className="vz-ax" textAnchor="middle">
                {d.x}
              </text>
              <rect
                x={cx - band / 2}
                y={PAD.t}
                width={band}
                height={H - PAD.t - PAD.b}
                fill="transparent"
                tabIndex={0}
                aria-label={`${d.x} ${d.y === null ? "자료 없음" : format(d.y)}`}
                onPointerMove={() => setHover(i)}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
              />
            </g>
          );
        })}
      </svg>
      {hover !== null && (
        <Tip x={PAD.l + band * (hover + 0.5)}>
          <b>{data[hover].y === null ? "자료 없음" : format(data[hover].y as number)}</b>
          <span>{data[hover].x}</span>
        </Tip>
      )}
    </div>
  );
}

export type Series = { name: string; points: { x: string; y: number | null; hollow?: boolean }[] };

/** 선 두 개 이하 (같은 단위). 가로선 0, 십자선은 가까운 해로 붙고 툴팁에 모든 계열 값 */
export function LineChart({ series, format, label, height = 220 }: { series: Series[]; format: (v: number) => string; label: string; height?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const uid = useId();
  const xs = series[0]?.points.map((p) => p.x) || [];
  const vals = series.flatMap((s) => s.points.map((p) => p.y)).filter((v): v is number => v !== null);
  if (!vals.length) return <p className="muted">표시할 숫자가 없습니다.</p>;
  const ticks = niceTicks(Math.min(0, ...vals), Math.max(0, ...vals));
  const lo = ticks[0];
  const hi = ticks[ticks.length - 1];
  const H = height;
  const R = 84; // 오른쪽 이름표 자리
  const y = (v: number) => PAD.t + ((hi - v) / (hi - lo)) * (H - PAD.t - PAD.b);
  const step = xs.length > 1 ? (W - PAD.l - R) / (xs.length - 1) : 0;
  const x = (i: number) => (xs.length > 1 ? PAD.l + step * i : (PAD.l + W - R) / 2);
  const segs = (pts: Series["points"]) => {
    const out: string[] = [];
    let cur = "";
    pts.forEach((p, i) => {
      if (p.y === null) {
        if (cur) out.push(cur);
        cur = "";
      } else cur += `${cur ? "L" : "M"}${x(i)},${y(p.y)}`;
    });
    if (cur) out.push(cur);
    return out;
  };
  // 선 끝 이름표: 마지막 값 위치, 겹치면 벌린다
  const ends = series.map((s, k) => {
    const i = s.points.map((p) => p.y !== null).lastIndexOf(true);
    return { k, i, yy: i >= 0 ? y(s.points[i].y as number) : null };
  });
  if (ends.length === 2 && ends[0].yy !== null && ends[1].yy !== null && Math.abs(ends[0].yy - ends[1].yy) < 14) {
    const up = ends[0].yy <= ends[1].yy ? 0 : 1;
    const mid = (ends[0].yy + ends[1].yy) / 2;
    ends[up].yy = mid - 7;
    ends[1 - up].yy = mid + 7;
  }
  const move = (e: React.PointerEvent<SVGRectElement>) => {
    const box = e.currentTarget.ownerSVGElement!.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    setHover(Math.max(0, Math.min(xs.length - 1, Math.round(step ? (px - PAD.l) / step : 0))));
  };
  return (
    <div className="vz" onPointerLeave={() => setHover(null)}>
      {series.length > 1 && (
        <div className="vz-legend" id={uid}>
          {series.map((s, k) => (
            <span key={s.name}>
              <i style={{ background: SERIES[k] }} />
              {s.name}
            </span>
          ))}
        </div>
      )}
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.l} x2={W - R} y1={y(t)} y2={y(t)} className={t === 0 ? "vz-zero" : "vz-grid"} />
            <text x={PAD.l - 8} y={y(t)} className="vz-ax" textAnchor="end" dominantBaseline="middle">
              {format(t)}
            </text>
          </g>
        ))}
        {xs.map((v, i) => (
          <text key={v} x={x(i)} y={H - 8} className="vz-ax" textAnchor="middle">
            {v}
          </text>
        ))}
        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={PAD.t} y2={H - PAD.b} className="vz-cross" />}
        {series.map((s, k) => (
          <g key={s.name}>
            {segs(s.points).map((d) => (
              <path key={d} d={d} fill="none" stroke={SERIES[k]} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            ))}
            {s.points.map((p, i) =>
              p.y === null ? null : p.hollow ? (
                <circle key={i} cx={x(i)} cy={y(p.y)} r={hover === i ? 5 : 4} fill="#fff" stroke={SERIES[k]} strokeWidth={2} />
              ) : (
                <circle key={i} cx={x(i)} cy={y(p.y)} r={hover === i ? 5 : 3} fill={SERIES[k]} stroke="#fff" strokeWidth={2} />
              ),
            )}
          </g>
        ))}
        {ends.map((e) =>
          e.yy === null ? null : (
            <text key={e.k} x={x(e.i) + 10} y={e.yy} className="vz-lab" dominantBaseline="middle">
              {series[e.k].name}
            </text>
          ),
        )}
        <rect
          x={PAD.l - step / 2}
          y={PAD.t}
          width={W - PAD.l - R + step}
          height={H - PAD.t - PAD.b}
          fill="transparent"
          tabIndex={0}
          aria-label={`${label}: 왼쪽·오른쪽 화살표로 해를 고릅니다`}
          onPointerMove={move}
          onFocus={() => setHover((h) => h ?? xs.length - 1)}
          onBlur={() => setHover(null)}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft") setHover((h) => Math.max(0, (h ?? xs.length) - 1));
            if (e.key === "ArrowRight") setHover((h) => Math.min(xs.length - 1, (h ?? -1) + 1));
          }}
        />
      </svg>
      {hover !== null && (
        <Tip x={x(hover)}>
          <span>{xs[hover]}</span>
          {series.map((s, k) => (
            <span key={s.name} className="vz-row">
              <i style={{ background: SERIES[k] }} />
              <b>{s.points[hover].y === null ? "없음" : format(s.points[hover].y as number)}</b>
              <span>{s.name}</span>
            </span>
          ))}
        </Tip>
      )}
    </div>
  );
}
