/** The sums behind a chart: nice axes, stacks, and the range the values cover. */
import type { ChartInput, Scale, Segment } from "./types"

export const round = (n: number, places = 6) => {
  const k = 10 ** places
  return Math.round(n * k) / k
}

/** The nearest 1, 2, 5 or 10 times a power of ten. `down` rounds the fraction up instead of to nearest. */
function niceNumber(range: number, roundIt: boolean): number {
  const exp = Math.floor(Math.log10(range))
  const f = range / 10 ** exp
  let nf: number
  if (roundIt) nf = f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10
  else nf = f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10
  return nf * 10 ** exp
}

/**
 * A "nice" axis for data from `min` to `max`. A fixed bound is kept as it is and
 * the step is chosen to fit it. A free bound is rounded out to a whole step.
 */
export function niceScale(
  min: number,
  max: number,
  opts: { fixedMin?: number; fixedMax?: number; maxTicks?: number } = {},
): Scale {
  const maxTicks = Math.max(2, opts.maxTicks ?? 6)
  let lo = opts.fixedMin ?? min
  let hi = opts.fixedMax ?? max
  if (hi < lo) [lo, hi] = [hi, lo]
  if (hi === lo) {
    if (lo === 0) hi = 1
    else if (opts.fixedMin === undefined) lo = lo > 0 ? 0 : lo - Math.abs(lo)
    else hi = lo + Math.abs(lo)
    if (hi === lo) hi = lo + 1
  }
  const step = niceNumber(niceNumber(hi - lo, false) / (maxTicks - 1), true)
  // lo and hi, not the raw bounds: they're already in order and apart.
  const first = opts.fixedMin !== undefined ? lo : Math.floor(lo / step + 1e-9) * step
  const last = opts.fixedMax !== undefined ? hi : Math.ceil(hi / step - 1e-9) * step
  const ticks: number[] = []
  for (let v = first, i = 0; v <= last + step * 1e-6 && i < 200; i++, v = first + i * step) {
    ticks.push(round(v))
  }
  return { min: round(first), max: round(last), step, ticks }
}

/**
 * Where each value of each series sits on the value axis. Stacked series add
 * up per category, with negatives stacking downwards on their own. Percent
 * stacks divide by the category's total first, so each stack spans 0 to 1.
 */
export function stackSeries(
  values: (number | null)[][],
  mode: "none" | "stacked" | "percent" = "none",
): (Segment | null)[][] {
  const cats = Math.max(0, ...values.map((v) => v.length))
  const out: (Segment | null)[][] = values.map(() => Array<Segment | null>(cats).fill(null))
  for (let c = 0; c < cats; c++) {
    let pos = 0
    let neg = 0
    const total = mode === "percent" ? values.reduce((s, v) => s + Math.abs(v[c] ?? 0), 0) || 1 : 1
    values.forEach((series, s) => {
      const raw = series[c]
      if (raw === null || raw === undefined || !Number.isFinite(raw)) return
      if (mode === "none") {
        out[s]![c] = { lo: Math.min(0, raw), hi: Math.max(0, raw), end: raw }
        return
      }
      const v = raw / total
      if (v >= 0) {
        out[s]![c] = { lo: pos, hi: pos + v, end: pos + v }
        pos += v
      } else {
        out[s]![c] = { lo: neg + v, hi: neg, end: neg + v }
        neg += v
      }
    })
  }
  return out
}

/** Start and end angles in radians for each slice, starting at 12 o'clock and going clockwise. */
export function pieAngles(values: (number | null)[]): { start: number; end: number }[] {
  const clean = values.map((v) => (v !== null && Number.isFinite(v) && v > 0 ? v : 0))
  const total = clean.reduce((a, b) => a + b, 0)
  let at = -Math.PI / 2
  return clean.map((v) => {
    const span = total > 0 ? (v / total) * Math.PI * 2 : 0
    const slice = { start: at, end: at + span }
    at += span
    return slice
  })
}

/** The range the value axis has to cover. */
export function numericDomain(el: ChartInput): { min: number; max: number } {
  const stacked = el.stacked ?? "none"
  if (stacked === "percent") return { min: 0, max: 1 }
  const segs = stackSeries(
    el.series.map((s) => s.values),
    stacked,
  )
  let min = Infinity
  let max = -Infinity
  for (const row of segs)
    for (const s of row) {
      if (!s) continue
      min = Math.min(min, el.kind === "line" ? s.end : s.lo)
      max = Math.max(max, el.kind === "line" ? s.end : s.hi)
    }
  if (!Number.isFinite(min)) return { min: 0, max: 1 }
  if (el.kind === "bar" || el.kind === "column" || el.kind === "area") {
    return { min: Math.min(min, 0), max: Math.max(max, 0) }
  }
  // Like Excel, a line chart only starts at zero when the data is spread out enough to need it.
  if (min >= 0 && max > 0 && (max - min) / max > 1 / 6) min = 0
  return { min, max }
}
