import { useMemo, useState } from 'react';
import { compact, fa, fa1 } from '../lib/format';

const smartFormat = (n: number) => (Math.abs(n) < 10 ? fa1(n) : compact(n));

export interface Series {
  key: string;
  label: string;
  color: string; // css color, e.g. rgb(var(--accent))
}

/** Lightweight SVG area/line chart (no external chart library). */
export function AreaChart({ data, series, height = 180, xLabel, yFormat = smartFormat }: { data: Array<Record<string, number>>; series: Series[]; height?: number; xLabel: (t: number) => string; yFormat?: (n: number) => string }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 600;
  const H = height;
  const pad = { t: 10, r: 8, b: 22, l: 36 };
  const max = useMemo(() => Math.max(1, ...data.flatMap((d) => series.map((s) => d[s.key] ?? 0))), [data, series]);
  const x = (i: number) => pad.l + (data.length <= 1 ? 0 : (i / (data.length - 1)) * (W - pad.l - pad.r));
  const y = (v: number) => pad.t + (1 - v / max) * (H - pad.t - pad.b);
  const ticks = [0, 0.5, 1].map((f) => f * max);
  const labelEvery = Math.max(1, Math.ceil(data.length / 6));

  if (!data.length) return <div className="flex h-40 items-center justify-center text-sm text-muted">داده‌ای وجود ندارد</div>;

  return (
    <div className="relative ltr" style={{ direction: 'ltr' }}>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" style={{ height: H }} preserveAspectRatio="none" role="img" aria-label="نمودار">
        {ticks.map((t, i) => (
          <g key={i}>
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="rgb(var(--line))" strokeDasharray="3 4" />
            <text x={pad.l - 6} y={y(t) + 3} textAnchor="end" fontSize="10" fill="rgb(var(--muted))">
              {yFormat(t)}
            </text>
          </g>
        ))}
        {series.map((s) => {
          const pts = data.map((d, i) => `${x(i)},${y(d[s.key] ?? 0)}`).join(' ');
          const area = `${x(0)},${y(0)} ${pts} ${x(data.length - 1)},${y(0)}`;
          return (
            <g key={s.key}>
              <polygon points={area} fill={s.color} opacity={0.12} />
              <polyline points={pts} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
            </g>
          );
        })}
        {data.map((d, i) =>
          i % labelEvery === 0 ? (
            <text key={i} x={x(i)} y={H - 6} textAnchor="middle" fontSize="10" fill="rgb(var(--muted))">
              {xLabel(d.t)}
            </text>
          ) : null
        )}
        {hover != null && <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={H - pad.b} stroke="rgb(var(--muted))" strokeOpacity={0.5} />}
        {data.map((_, i) => (
          <rect
            key={i}
            x={x(i) - (W - pad.l - pad.r) / Math.max(1, data.length - 1) / 2}
            y={0}
            width={(W - pad.l - pad.r) / Math.max(1, data.length - 1)}
            height={H}
            fill="transparent"
            onMouseEnter={() => setHover(i)}
            onMouseLeave={() => setHover(null)}
            onTouchStart={() => setHover(i)}
          />
        ))}
      </svg>
      {hover != null && data[hover] && (
        <div className="pointer-events-none absolute top-1 rounded-lg border border-line bg-panel px-2.5 py-1.5 text-[11px] shadow-lg" style={{ left: `${Math.min(75, Math.max(5, (x(hover) / W) * 100))}%`, direction: 'rtl' }}>
          <div className="mb-0.5 text-muted">{xLabel(data[hover].t)}</div>
          {series.map((s) => (
            <div key={s.key} className="flex items-center gap-1.5">
              <span className="inline-block h-2 w-2 rounded-full" style={{ background: s.color }} />
              {s.label}: <b className="num">{fa(data[hover][s.key] ?? 0)}</b>
            </div>
          ))}
        </div>
      )}
      <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-muted" style={{ direction: 'rtl' }}>
        {series.map((s) => (
          <span key={s.key} className="flex items-center gap-1.5">
            <span className="inline-block h-2 w-2 rounded-full" style={{ background: s.color }} />
            {s.label}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Horizontal bars for ranked lists. */
export function BarList({ items, format = compact }: { items: Array<{ label: string; value: number; sub?: string }>; format?: (n: number) => string }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  if (!items.length) return <div className="py-6 text-center text-sm text-muted">داده‌ای وجود ندارد</div>;
  return (
    <ul className="space-y-2.5">
      {items.map((i) => (
        <li key={i.label}>
          <div className="mb-1 flex items-center justify-between gap-2 text-xs">
            <span className="ltr truncate font-medium">{i.label}</span>
            <span className="num shrink-0 text-muted">
              {format(i.value)}
              {i.sub ? ` · ${i.sub}` : ''}
            </span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-panel2">
            <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${(i.value / max) * 100}%` }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function Ring({ value, label, tone = 'rgb(var(--accent))' }: { value: number; label: string; tone?: string }) {
  const r = 34;
  const c = 2 * Math.PI * r;
  const v = Math.max(0, Math.min(1, value));
  return (
    <div className="relative flex h-24 w-24 items-center justify-center">
      <svg viewBox="0 0 80 80" className="absolute inset-0 -rotate-90">
        <circle cx="40" cy="40" r={r} fill="none" stroke="rgb(var(--line))" strokeWidth="7" />
        <circle cx="40" cy="40" r={r} fill="none" stroke={tone} strokeWidth="7" strokeLinecap="round" strokeDasharray={`${c * v} ${c}`} />
      </svg>
      <div className="text-center">
        <div className="num text-lg font-bold">{fa(v * 100)}٪</div>
        <div className="text-[10px] text-muted">{label}</div>
      </div>
    </div>
  );
}
