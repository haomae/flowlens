import { useEffect, useRef, useState } from 'react'

// 实测容器宽度，保证图表左右拉满且指针交互坐标正确
function useContainerWidth(min = 320) {
  const ref = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(min)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setW(Math.max(min, el.clientWidth)))
    ro.observe(el)
    setW(Math.max(min, el.clientWidth))
    return () => ro.disconnect()
  }, [min])
  return { ref, w }
}

const BLUE = '#4a9bf5'
const BLUE_SOFT = '#dbeafe'
const INK_2 = '#64748b'
const GRID = '#e8f0fa'

export interface ChartPoint { label: string; value: number }

function smoothPath(xs: number[], ys: number[]): string {
  if (!xs.length) return ''
  if (xs.length === 1) return `M ${xs[0]},${ys[0]}`
  let d = `M ${xs[0]},${ys[0]}`
  for (let i = 1; i < xs.length; i++) {
    const cx = (xs[i - 1] + xs[i]) / 2
    d += ` C ${cx},${ys[i - 1]} ${cx},${ys[i]} ${xs[i]},${ys[i]}`
  }
  return d
}

function niceMax(v: number): number {
  if (v <= 0) return 1
  const pow = Math.pow(10, Math.floor(Math.log10(v)))
  const n = v / pow
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10
  return step * pow
}

function nearestIndex(xs: number[], px: number): number {
  let idx = 0
  let best = Infinity
  xs.forEach((x, i) => {
    const d = Math.abs(x - px)
    if (d < best) { best = d; idx = i }
  })
  return idx
}

function Tip({ leftPct, align, label, value, color }: {
  leftPct: number; align: string; label: string; value: string; color: string
}) {
  return (
    <div style={{
      position: 'absolute', left: `${leftPct}%`, top: 4, transform: align,
      background: '#0f172a', color: '#f8fafc', padding: '6px 9px', borderRadius: 7,
      fontSize: 11, pointerEvents: 'none', whiteSpace: 'nowrap', zIndex: 2,
      boxShadow: '0 6px 18px rgba(15,23,42,.25)', animation: 'xenv-fade .12s ease-out',
    }}>
      <div style={{ opacity: .6, fontSize: 10, display: 'flex', alignItems: 'center', gap: 4 }}>
        <span style={{ width: 6, height: 6, borderRadius: 3, background: color }} />{label}
      </div>
      <div style={{ fontWeight: 600, marginTop: 2 }}>{value}</div>
    </div>
  )
}

export function LineAreaChart({
  points, height = 190, color = BLUE, unit = '条', id = 'line',
}: { points: ChartPoint[]; height?: number; color?: string; unit?: string; id?: string }) {
  const [hover, setHover] = useState<number | null>(null)
  const { ref: wrapRef, w } = useContainerWidth()
  const pad = { l: 34, r: 14, t: 16, b: 26 }
  const plotW = w - pad.l - pad.r
  const plotH = height - pad.t - pad.b
  const max = niceMax(Math.max(1, ...points.map((p) => p.value)))
  const n = points.length
  const xs = points.map((_, i) => pad.l + (n <= 1 ? plotW / 2 : (i / (n - 1)) * plotW))
  const ys = points.map((p) => pad.t + (1 - p.value / max) * plotH)
  const line = smoothPath(xs, ys)
  const area = n > 0 ? `${line} L ${xs[n - 1]},${pad.t + plotH} L ${xs[0]},${pad.t + plotH} Z` : ''
  const gid = `xenv-grad-${id}`

  const onMove = (e: React.MouseEvent) => {
    const el = wrapRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const px = ((e.clientX - rect.left) / rect.width) * w
    setHover(nearestIndex(xs, px))
  }

  const hoverLeft = hover !== null ? (xs[hover] / w) * 100 : 0
  const align = hover === 0 ? 'translateX(0)' : hover === n - 1 ? 'translateX(-100%)' : 'translateX(-50%)'

  return (
    <div ref={wrapRef} style={{ position: 'relative' }} onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${w} ${height}`} width={w} height={height} role="img" style={{ display: 'block', cursor: 'crosshair' }}>
        <defs>
          <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.30" />
            <stop offset="100%" stopColor={color} stopOpacity="0.01" />
          </linearGradient>
        </defs>
        {[0, 0.25, 0.5, 0.75, 1].map((g) => {
          const y = pad.t + g * plotH
          return (
            <g key={g}>
              <line x1={pad.l} y1={y} x2={w - pad.r} y2={y} stroke={GRID} strokeWidth="1" />
              <text x={pad.l - 8} y={y + 4} textAnchor="end" fontSize="10" fill={INK_2}>{Math.round(max * (1 - g))}</text>
            </g>
          )
        })}
        {area && <path className="xenv-area" d={area} fill={`url(#${gid})`} />}
        {line && <path className="xenv-line-path" pathLength={1} d={line} fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />}
        {points.map((p, i) => (
          <g key={i}>
            <circle className="xenv-dot" cx={xs[i]} cy={ys[i]} r={hover === i ? 4 : 2} fill="#fff" stroke={color} strokeWidth="1.8"
              style={{ transition: 'r .12s ease' }} />
            {i % Math.ceil(n / 8) === 0 && (
              <text x={xs[i]} y={height - 8} textAnchor="middle" fontSize="10" fill={INK_2}>{p.label}</text>
            )}
          </g>
        ))}
        {hover !== null && (
          <line x1={xs[hover]} y1={pad.t} x2={xs[hover]} y2={pad.t + plotH} stroke={color} strokeWidth="1" strokeDasharray="3 3" opacity=".55" />
        )}
      </svg>
      {hover !== null && points[hover] && (
        <Tip leftPct={hoverLeft} align={align} label={points[hover].label} value={`${points[hover].value} ${unit}`} color={color} />
      )}
    </div>
  )
}

export function BarChart({
  points, height = 180, color = BLUE, unit = '条', highlightMax = true,
}: { points: ChartPoint[]; height?: number; color?: string; unit?: string; highlightMax?: boolean }) {
  const [hover, setHover] = useState<number | null>(null)
  const { ref: wrapRef, w } = useContainerWidth()
  const pad = { l: 34, r: 14, t: 16, b: 26 }
  const plotW = w - pad.l - pad.r
  const plotH = height - pad.t - pad.b
  const max = niceMax(Math.max(1, ...points.map((p) => p.value)))
  const n = points.length
  const slot = plotW / Math.max(n, 1)
  const bw = Math.max(2, slot * 0.56)
  const peak = Math.max(...points.map((p) => p.value), 0)

  const hoverLeft = hover !== null ? ((pad.l + hover * slot + slot / 2) / w) * 100 : 0

  return (
    <div ref={wrapRef} style={{ position: 'relative' }}>
      <svg viewBox={`0 0 ${w} ${height}`} width={w} height={height} role="img" style={{ display: 'block' }}>
        {[0, 0.25, 0.5, 0.75, 1].map((g) => {
          const y = pad.t + g * plotH
          return (
            <g key={g}>
              <line x1={pad.l} y1={y} x2={w - pad.r} y2={y} stroke={GRID} strokeWidth="1" />
              <text x={pad.l - 8} y={y + 4} textAnchor="end" fontSize="10" fill={INK_2}>{Math.round(max * (1 - g))}</text>
            </g>
          )
        })}
        {points.map((p, i) => {
          const h = Math.max(p.value > 0 ? 3 : 0, (p.value / max) * plotH)
          const x = pad.l + i * slot + (slot - bw) / 2
          const y = pad.t + plotH - h
          const hot = highlightMax && p.value === peak && peak > 0
          const isHover = hover === i
          return (
            <g key={i} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={pad.l + i * slot} y={pad.t} width={slot} height={plotH} fill="transparent" style={{ cursor: 'pointer' }} />
              <rect
                className="xenv-bar"
                style={{ animationDelay: `${i * 16}ms` }}
                x={x} y={y} width={bw} height={h} rx={Math.min(3, bw / 2)}
                fill={isHover || hot ? color : BLUE_SOFT}
                opacity={hover === null || isHover ? 1 : 0.55}
              />
              {i % Math.ceil(n / 8) === 0 && (
                <text x={x + bw / 2} y={height - 8} textAnchor="middle" fontSize="10" fill={INK_2}>{p.label}</text>
              )}
            </g>
          )
        })}
      </svg>
      {hover !== null && points[hover] && (
        <Tip leftPct={hoverLeft} align={hover === 0 ? 'translateX(0)' : hover === n - 1 ? 'translateX(-100%)' : 'translateX(-50%)'}
          label={points[hover].label} value={`${points[hover].value} ${unit}`} color={color} />
      )}
    </div>
  )
}

export interface DonutSegment { label: string; value: number; color: string }

export function DonutChart({
  segments, size = 168, thickness = 20, centerLabel = '总计', centerValue,
}: { segments: DonutSegment[]; size?: number; thickness?: number; centerLabel?: string; centerValue?: string | number }) {
  const [hover, setHover] = useState<number | null>(null)
  const total = segments.reduce((s, x) => s + x.value, 0)
  const r = (size - thickness) / 2
  const c = 2 * Math.PI * r
  let offset = 0
  const active = hover !== null ? segments[hover] : null
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 18, flexWrap: 'wrap' }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#eef4fc" strokeWidth={thickness} />
        <g transform={`rotate(-90 ${size / 2} ${size / 2})`}>
          {segments.map((seg, i) => {
            const frac = total > 0 ? seg.value / total : 0
            const len = frac * c
            const el = (
              <circle
                key={seg.label}
                cx={size / 2} cy={size / 2} r={r}
                fill="none" stroke={seg.color}
                strokeWidth={hover === i ? thickness + 6 : thickness}
                opacity={hover === null || hover === i ? 1 : 0.32}
                strokeDasharray={`${Math.max(0, len - 2)} ${c - Math.max(0, len - 2)}`}
                strokeDashoffset={-offset}
                style={{ transition: 'stroke-width .18s ease, opacity .18s ease', cursor: 'pointer' }}
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
              />
            )
            offset += len
            return el
          })}
        </g>
        <text x="50%" y={size / 2 - 2} textAnchor="middle" fontSize="22" fontWeight="600" fill="#0f172a">
          {active ? active.value : (centerValue ?? total)}
        </text>
        <text x="50%" y={size / 2 + 16} textAnchor="middle" fontSize="11" fill={INK_2}>
          {active ? active.label : centerLabel}
        </text>
      </svg>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 130 }}>
        {segments.map((seg, i) => (
          <div
            key={seg.label}
            onMouseEnter={() => setHover(i)}
            onMouseLeave={() => setHover(null)}
            style={{
              display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer',
              padding: '4px 6px', borderRadius: 6,
              background: hover === i ? '#eef5fe' : 'transparent',
              transition: 'background .15s ease',
            }}
          >
            <span style={{ width: 9, height: 9, borderRadius: 3, background: seg.color, flex: 'none' }} />
            <span style={{ color: '#334155', flex: 1 }}>{seg.label}</span>
            <b style={{ color: '#0f172a', fontVariantNumeric: 'tabular-nums' }}>{seg.value}</b>
            <span style={{ color: INK_2, fontSize: 11, width: 36, textAlign: 'right' }}>
              {total > 0 ? `${Math.round((seg.value / total) * 100)}%` : '—'}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

export function HBarList({
  items, color = BLUE, unit = '条', formatter,
}: { items: { label: string; value: number; hint?: string }[]; color?: string; unit?: string; formatter?: (v: number) => string }) {
  const max = Math.max(1, ...items.map((x) => x.value))
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {items.map((it, i) => (
        <div key={`${it.label}-${i}`} className="xenv-hbar-row" style={{ padding: '3px 4px', borderRadius: 6, transition: 'background .15s ease' }}>
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: 4, gap: 8 }}>
            <span style={{ fontSize: 12.5, color: '#334155', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {it.label}
            </span>
            <span style={{ fontSize: 12, color: INK_2, flex: 'none' }}>
              {it.hint ? `${it.hint} · ` : ''}<b style={{ color: '#0f172a' }}>{formatter ? formatter(it.value) : `${it.value} ${unit}`}</b>
            </span>
          </div>
          <div className="xenv-hbar-track" style={{ height: 7, borderRadius: 4, background: '#eef4fc', overflow: 'hidden', transition: 'background .15s ease' }}>
            <div className="xenv-hbar-fill" style={{ width: `${Math.round((it.value / max) * 100)}%`, height: '100%', borderRadius: 4, background: color, animationDelay: `${i * 60}ms` }} />
          </div>
        </div>
      ))}
    </div>
  )
}

export function Sparkline({ values, color = BLUE, width = 92, height = 28 }: { values: number[]; color?: string; width?: number; height?: number }) {
  const max = Math.max(1, ...values)
  const n = values.length
  const xs = values.map((_, i) => (n <= 1 ? width / 2 : (i / (n - 1)) * width))
  const ys = values.map((v) => height - 3 - (v / max) * (height - 6))
  const d = smoothPath(xs, ys)
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ display: 'block', overflow: 'visible' }}>
      {d && <path d={d} fill="none" stroke={color} strokeWidth="1.8" strokeLinecap="round" opacity=".85" />}
      {n > 0 && <circle cx={xs[n - 1]} cy={ys[n - 1]} r="2.4" fill={color} />}
    </svg>
  )
}
