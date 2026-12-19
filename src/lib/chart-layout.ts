import type { ChartElement } from "@/types/presentation"

export type ChartInput = Pick<
  ChartElement,
  "kind" | "stacked" | "categories" | "series" | "title" | "legend" | "axes" | "font"
> & { w: number; h: number }

export interface Segment {
  lo: number
  hi: number
  /** Where a line or the top of a stack ends: the value itself, or the running total when stacked. */
  end: number
}

export interface Scale {
  min: number
  max: number
  step: number
  ticks: number[]
}

export interface ChartText {
  x: number
  y: number
  text: string
  anchor: "start" | "middle" | "end"
  size: number
  weight?: number
  color?: string
}

export type ChartMark =
  | { kind: "rect"; x: number; y: number; w: number; h: number; color: string }
  | { kind: "line"; d: string; color: string; width: number }
  | { kind: "area"; d: string; color: string }
  | { kind: "slice"; d: string; color: string }
  | { kind: "dot"; x: number; y: number; r: number; color: string }

export interface ChartLayout {
  w: number
  h: number
  texts: ChartText[]
  grid: { x1: number; y1: number; x2: number; y2: number }[]
  axes: { x1: number; y1: number; x2: number; y2: number }[]
  marks: ChartMark[]
  dataLabels: ChartText[]
  legend: { x: number; y: number; size: number; color: string; name: string }[]
}

export const PALETTE = ["#4472C4", "#ED7D31", "#A5A5A5", "#FFC000", "#5B9BD5", "#70AD47"]

const round = (n: number, places = 6) => {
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
        out[s][c] = { lo: Math.min(0, raw), hi: Math.max(0, raw), end: raw }
        return
      }
      const v = raw / total
      if (v >= 0) {
        out[s][c] = { lo: pos, hi: pos + v, end: pos + v }
        pos += v
      } else {
        out[s][c] = { lo: neg + v, hi: neg, end: neg + v }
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

const FORMAT = /^(.*?)([#0,]+(?:\.[0#]+)?)(%?)(.*)$/

const literal = (s: string) => s.replace(/["\\_*]/g, "")

/** Formats a value with a spreadsheet number format. Handles percent, thousands separators, decimals and a prefix or suffix. */
export function formatValue(v: number, format?: string): string {
  const code = format?.split(";")[0]
  const m = code && code !== "General" ? FORMAT.exec(code) : null
  if (!m) return String(round(v, 10))
  const [, prefix, digits, percent, suffix] = m
  const scaled = percent ? v * 100 : v
  // toFixed throws past 100 places; nobody reads more than a few.
  const places = Math.min(20, digits.split(".")[1]?.length ?? 0)
  const fixed = Math.abs(scaled).toFixed(places)
  const [whole, frac] = fixed.split(".")
  const body = digits.includes(",") ? whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",") : whole
  const sign = scaled < 0 && Number(fixed) !== 0 ? "-" : ""
  return `${sign}${literal(prefix)}${body}${frac ? `.${frac}` : ""}${percent}${literal(suffix)}`
}

const textWidth = (text: string, size: number) => text.length * size * 0.55

const isLight = (hex: string) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex)
  if (!m) return false
  const n = parseInt(m[1], 16)
  const lum = 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)
  return lum > 150
}

/** One colour per slice. The first is the series colour, the rest come from the Office palette. */
export function sliceColors(base: string, count: number): string[] {
  const rest = PALETTE.filter((c) => c.toLowerCase() !== base.toLowerCase())
  return Array.from({ length: count }, (_, i) => (i === 0 ? base : rest[(i - 1) % rest.length]))
}

function numericDomain(el: ChartInput): { min: number; max: number } {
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

function arc(cx: number, cy: number, r0: number, r1: number, a0: number, a1: number): string {
  const span = a1 - a0
  const full = span >= Math.PI * 2 - 1e-6
  const end = full ? a0 + Math.PI * 2 - 1e-4 : a1
  const large = end - a0 > Math.PI ? 1 : 0
  const p = (r: number, a: number) =>
    `${round(cx + r * Math.cos(a), 3)} ${round(cy + r * Math.sin(a), 3)}`
  if (r0 <= 0) return `M${cx} ${cy} L${p(r1, a0)} A${r1} ${r1} 0 ${large} 1 ${p(r1, end)} Z`
  return `M${p(r1, a0)} A${r1} ${r1} 0 ${large} 1 ${p(r1, end)} L${p(r0, end)} A${r0} ${r0} 0 ${large} 0 ${p(r0, a0)} Z`
}

/**
 * All the geometry for a chart in its own w×h box, so the view only has to
 * draw it. Text widths are estimated, since there's no DOM here.
 */
export function layoutChart(el: ChartInput): ChartLayout {
  const { w, h, font } = el
  const size = font.size
  const out: ChartLayout = {
    w,
    h,
    texts: [],
    grid: [],
    axes: [],
    marks: [],
    dataLabels: [],
    legend: [],
  }
  const pad = size * 0.7
  const box = { x: pad, y: pad, w: Math.max(1, w - pad * 2), h: Math.max(1, h - pad * 2) }

  if (el.title) {
    const ts = size * 1.3
    const th = ts * 1.6
    out.texts.push({
      x: box.x + box.w / 2,
      y: box.y + th / 2,
      text: el.title,
      anchor: "middle",
      size: ts,
      weight: 700,
    })
    box.y += th
    box.h -= th
  }

  const round_ = el.kind === "pie" || el.kind === "doughnut"
  const first = el.series[0]
  const slices =
    round_ && first
      ? sliceColors(first.color, Math.max(el.categories.length, first.values.length))
      : []
  const legendItems = round_
    ? slices.map((color, i) => ({ name: el.categories[i] ?? String(i + 1), color }))
    : el.series.map((s) => ({ name: s.name, color: s.color }))
  const placement = el.legend ?? "none"
  if (placement !== "none" && legendItems.length > 0) {
    const swatch = size * 0.8
    const gap = size * 0.4
    const rowH = size * 1.6
    const itemW = (n: string) => swatch + gap + textWidth(n, size) + size * 1.2
    if (placement === "top" || placement === "bottom") {
      const rows: (typeof legendItems)[] = [[]]
      let used = 0
      for (const item of legendItems) {
        const iw = itemW(item.name)
        if (used + iw > box.w && rows[rows.length - 1].length > 0) {
          rows.push([])
          used = 0
        }
        rows[rows.length - 1].push(item)
        used += iw
      }
      const top = placement === "top" ? box.y : box.y + box.h - rows.length * rowH
      rows.forEach((row, ri) => {
        const rowW = row.reduce((s, it) => s + itemW(it.name), 0) - size * 1.2
        let x = box.x + (box.w - rowW) / 2
        for (const it of row) {
          out.legend.push({
            x,
            y: top + ri * rowH + rowH / 2,
            size,
            color: it.color,
            name: it.name,
          })
          x += itemW(it.name)
        }
      })
      if (placement === "top") box.y += rows.length * rowH
      box.h -= rows.length * rowH
    } else {
      const colW = Math.max(...legendItems.map((it) => itemW(it.name))) - size * 0.6
      const top = box.y + (box.h - legendItems.length * rowH) / 2
      const x = placement === "left" ? box.x : box.x + box.w - colW
      legendItems.forEach((it, i) =>
        out.legend.push({ x, y: top + i * rowH + rowH / 2, size, color: it.color, name: it.name }),
      )
      if (placement === "left") box.x += colW
      box.w -= colW
    }
  }
  box.w = Math.max(1, box.w)
  box.h = Math.max(1, box.h)

  if (round_) {
    layoutPie(el, out, box, slices)
    return out
  }
  layoutAxes(el, out, box)
  return out
}

function layoutPie(
  el: ChartInput,
  out: ChartLayout,
  box: { x: number; y: number; w: number; h: number },
  colors: string[],
) {
  const series = el.series[0]
  if (!series) return
  const cx = box.x + box.w / 2
  const cy = box.y + box.h / 2
  const r1 = (Math.min(box.w, box.h) / 2) * 0.92
  const r0 = el.kind === "doughnut" ? r1 * 0.55 : 0
  const angles = pieAngles(series.values)
  angles.forEach((a, i) => {
    if (a.end <= a.start) return
    out.marks.push({ kind: "slice", d: arc(cx, cy, r0, r1, a.start, a.end), color: colors[i] })
    if (series.labels) {
      const mid = (a.start + a.end) / 2
      const r = (r0 + r1) / 2
      out.dataLabels.push({
        x: cx + r * Math.cos(mid),
        y: cy + r * Math.sin(mid),
        text: formatValue(series.values[i] ?? 0, el.axes?.format),
        anchor: "middle",
        size: el.font.size,
        color: isLight(colors[i]) ? "#000000" : "#ffffff",
      })
    }
  })
}

function layoutAxes(
  el: ChartInput,
  out: ChartLayout,
  box: { x: number; y: number; w: number; h: number },
) {
  const size = el.font.size
  const horizontal = el.kind === "bar"
  const scatter = el.kind === "scatter"
  const percent = el.stacked === "percent"
  const format = el.axes?.format ?? (percent ? "0%" : undefined)
  const dom = numericDomain(el)
  const valueScale = niceScale(dom.min, dom.max, {
    fixedMin: el.axes?.valueMin,
    fixedMax: el.axes?.valueMax,
    maxTicks: Math.max(3, Math.min(8, Math.floor((horizontal ? box.w : box.h) / (size * 4)))),
  })

  const xs = scatter
    ? el.series
        .flatMap((s) => s.x ?? s.values.map((_, i) => i + 1))
        .filter((x): x is number => x !== null && Number.isFinite(x))
    : []
  const xScale = scatter
    ? niceScale(
        Math.min(...xs, Infinity) === Infinity ? 0 : Math.min(...xs),
        Math.max(...xs, -Infinity) === -Infinity ? 1 : Math.max(...xs),
        {
          maxTicks: Math.max(3, Math.min(8, Math.floor(box.w / (size * 5)))),
        },
      )
    : null

  const cats = el.categories.length || Math.max(0, ...el.series.map((s) => s.values.length))
  const catNames = Array.from({ length: cats }, (_, i) => el.categories[i] ?? String(i + 1))
  const valueLabels = valueScale.ticks.map((t) => formatValue(t, format))
  const xLabels = xScale ? xScale.ticks.map((t) => formatValue(t)) : []

  // Space for the labels on the left and along the bottom.
  const leftLabelW = horizontal
    ? Math.max(...catNames.map((c) => textWidth(c, size)), 0)
    : Math.max(...valueLabels.map((l) => textWidth(l, size)), 0)
  const left = leftLabelW + size * 0.6
  const bottom = size * 1.8
  const plot = {
    x: box.x + left,
    y: box.y + size * 0.5,
    w: Math.max(1, box.w - left - size * 0.8),
    h: Math.max(1, box.h - bottom - size * 0.5),
  }

  const px = (v: number, s: Scale) => plot.x + ((v - s.min) / (s.max - s.min)) * plot.w
  const py = (v: number, s: Scale) => plot.y + plot.h - ((v - s.min) / (s.max - s.min)) * plot.h
  const catW = (horizontal ? plot.h : plot.w) / Math.max(1, cats)
  const catCentre = (i: number) =>
    el.kind === "area"
      ? (horizontal ? plot.y : plot.x) +
        (cats > 1
          ? (i / (cats - 1)) * (horizontal ? plot.h : plot.w)
          : (horizontal ? plot.h : plot.w) / 2)
      : horizontal
        ? plot.y + plot.h - (i + 0.5) * catW
        : plot.x + (i + 0.5) * catW

  const grid = el.axes?.gridlines !== false
  // Gridlines and value labels.
  valueScale.ticks.forEach((t, i) => {
    if (horizontal) {
      const x = px(t, valueScale)
      if (grid) out.grid.push({ x1: x, y1: plot.y, x2: x, y2: plot.y + plot.h })
      out.texts.push({
        x,
        y: plot.y + plot.h + size * 1.1,
        text: valueLabels[i],
        anchor: "middle",
        size,
      })
    } else if (scatter) {
      const y = py(t, valueScale)
      if (grid) out.grid.push({ x1: plot.x, y1: y, x2: plot.x + plot.w, y2: y })
      out.texts.push({ x: plot.x - size * 0.5, y, text: valueLabels[i], anchor: "end", size })
    } else {
      const y = py(t, valueScale)
      if (grid) out.grid.push({ x1: plot.x, y1: y, x2: plot.x + plot.w, y2: y })
      out.texts.push({ x: plot.x - size * 0.5, y, text: valueLabels[i], anchor: "end", size })
    }
  })

  if (scatter && xScale) {
    xScale.ticks.forEach((t, i) => {
      const x = px(t, xScale)
      if (grid) out.grid.push({ x1: x, y1: plot.y, x2: x, y2: plot.y + plot.h })
      out.texts.push({
        x,
        y: plot.y + plot.h + size * 1.1,
        text: xLabels[i],
        anchor: "middle",
        size,
      })
    })
  } else {
    const every = Math.max(
      1,
      Math.ceil(
        Math.max(...catNames.map((c) => textWidth(c, size)), 0) /
          Math.max(1, horizontal ? Math.max(catW, size * 1.6) : catW * 0.95),
      ),
    )
    catNames.forEach((name, i) => {
      if (i % every !== 0) return
      const c = catCentre(i)
      if (horizontal)
        out.texts.push({ x: plot.x - size * 0.5, y: c, text: name, anchor: "end", size })
      else
        out.texts.push({
          x: c,
          y: plot.y + plot.h + size * 1.1,
          text: name,
          anchor: "middle",
          size,
        })
    })
  }

  // Axis lines. The category axis sits at zero, which is the plot edge unless the data goes negative.
  const zeroV = Math.min(Math.max(0, valueScale.min), valueScale.max)
  if (horizontal) {
    const x0 = px(zeroV, valueScale)
    out.axes.push({ x1: x0, y1: plot.y, x2: x0, y2: plot.y + plot.h })
  } else if (scatter && xScale) {
    out.axes.push({ x1: plot.x, y1: plot.y + plot.h, x2: plot.x + plot.w, y2: plot.y + plot.h })
    out.axes.push({ x1: plot.x, y1: plot.y, x2: plot.x, y2: plot.y + plot.h })
  } else {
    const y0 = py(zeroV, valueScale)
    out.axes.push({ x1: plot.x, y1: y0, x2: plot.x + plot.w, y2: y0 })
  }

  const segs = stackSeries(
    el.series.map((s) => s.values),
    el.stacked ?? "none",
  )
  const stacked = (el.stacked ?? "none") !== "none"
  const labelFormat = el.axes?.format

  if (el.kind === "column" || el.kind === "bar") {
    const n = stacked ? 1 : Math.max(1, el.series.length)
    const barW = catW / (n + 1.5)
    el.series.forEach((s, si) => {
      segs[si].forEach((seg, ci) => {
        if (!seg) return
        const slot = stacked ? 0 : si
        const offset = (slot - (n - 1) / 2) * barW
        if (horizontal) {
          const a = px(seg.lo, valueScale)
          const b = px(seg.hi, valueScale)
          const cy = catCentre(ci) + offset
          out.marks.push({
            kind: "rect",
            x: a,
            y: cy - barW / 2,
            w: Math.max(0, b - a),
            h: barW,
            color: s.color,
          })
          if (s.labels) {
            const raw = s.values[ci] ?? 0
            out.dataLabels.push(
              stacked
                ? {
                    x: (a + b) / 2,
                    y: cy,
                    text: formatValue(raw, labelFormat),
                    anchor: "middle",
                    size,
                    color: isLight(s.color) ? "#000000" : "#ffffff",
                  }
                : {
                    x: raw >= 0 ? b + size * 0.3 : a - size * 0.3,
                    y: cy,
                    text: formatValue(raw, labelFormat),
                    anchor: raw >= 0 ? "start" : "end",
                    size,
                  },
            )
          }
        } else {
          const a = py(seg.hi, valueScale)
          const b = py(seg.lo, valueScale)
          const cx = catCentre(ci) + offset
          out.marks.push({
            kind: "rect",
            x: cx - barW / 2,
            y: a,
            w: barW,
            h: Math.max(0, b - a),
            color: s.color,
          })
          if (s.labels) {
            const raw = s.values[ci] ?? 0
            out.dataLabels.push(
              stacked
                ? {
                    x: cx,
                    y: (a + b) / 2,
                    text: formatValue(raw, labelFormat),
                    anchor: "middle",
                    size,
                    color: isLight(s.color) ? "#000000" : "#ffffff",
                  }
                : {
                    x: cx,
                    y: raw >= 0 ? a - size * 0.7 : b + size * 0.7,
                    text: formatValue(raw, labelFormat),
                    anchor: "middle",
                    size,
                  },
            )
          }
        }
      })
    })
    return
  }

  if (el.kind === "scatter" && xScale) {
    el.series.forEach((s) => {
      s.values.forEach((v, i) => {
        const x = s.x?.[i] ?? i + 1
        if (v === null || v === undefined || x === null) return
        const cx = px(x, xScale)
        const cy = py(v, valueScale)
        out.marks.push({ kind: "dot", x: cx, y: cy, r: size * 0.3, color: s.color })
        if (s.labels)
          out.dataLabels.push({
            x: cx,
            y: cy - size * 0.8,
            text: formatValue(v, labelFormat),
            anchor: "middle",
            size,
          })
      })
    })
    return
  }

  if (el.kind === "line") {
    el.series.forEach((s, si) => {
      let d = ""
      const dots: ChartMark[] = []
      segs[si].forEach((seg, ci) => {
        if (!seg) return
        const x = catCentre(ci)
        const y = py(seg.end, valueScale)
        d += `${segs[si][ci - 1] ? "L" : "M"}${round(x, 2)} ${round(y, 2)} `
        dots.push({ kind: "dot", x, y, r: size * 0.25, color: s.color })
        if (s.labels) {
          out.dataLabels.push({
            x,
            y: y - size * 0.8,
            text: formatValue(s.values[ci] ?? 0, labelFormat),
            anchor: "middle",
            size,
          })
        }
      })
      if (d)
        out.marks.push({
          kind: "line",
          d: d.trim(),
          color: s.color,
          width: Math.max(2, size * 0.2),
        })
      out.marks.push(...dots)
    })
    return
  }

  // Area. Each series fills down to the one below it, or to zero.
  el.series.forEach((s, si) => {
    const top: string[] = []
    const bottomPts: string[] = []
    segs[si].forEach((seg, ci) => {
      if (!seg) return
      const x = round(catCentre(ci), 2)
      top.push(`${x} ${round(py(seg.hi, valueScale), 2)}`)
      bottomPts.unshift(`${x} ${round(py(seg.lo, valueScale), 2)}`)
    })
    if (top.length === 0) return
    out.marks.push({
      kind: "area",
      d: `M${top.join(" L")} L${bottomPts.join(" L")} Z`,
      color: s.color,
    })
    if (s.labels) {
      segs[si].forEach((seg, ci) => {
        if (!seg) return
        out.dataLabels.push({
          x: catCentre(ci),
          y: py((seg.lo + seg.hi) / 2, valueScale),
          text: formatValue(s.values[ci] ?? 0, labelFormat),
          anchor: "middle",
          size,
        })
      })
    }
  })
}
