/** The marks of a chart with axes: bars, columns, lines, areas and dots, with their value labels. */
import { layoutFrame, plotFor, type Plot } from "./axes"
import { round, stackSeries } from "./scale"
import { inkOn, valueLabel } from "./text"
import type { Box, ChartInput, ChartLayout, ChartMark, ChartText, Scale, Segment } from "./types"

type Segments = (Segment | null)[][]

/**
 * Where a bar's value goes: inside it when stacked, otherwise just past its
 * end, on the side the value points to. `from` and `to` run along the bar and
 * `mid` is across it.
 */
function barLabel(
  el: ChartInput,
  value: number,
  bar: { from: number; to: number; mid: number; color: string; stacked: boolean },
): ChartText {
  const { from, to, mid } = bar
  const size = el.font.size
  const horizontal = el.kind === "bar"
  if (bar.stacked) {
    const along = (from + to) / 2
    const at = horizontal ? { x: along, y: mid } : { x: mid, y: along }
    return valueLabel(el, value, { ...at, color: inkOn(bar.color) })
  }
  if (horizontal) {
    const x = value >= 0 ? to + size * 0.3 : from - size * 0.3
    return valueLabel(el, value, { x, y: mid, anchor: value >= 0 ? "start" : "end" })
  }
  return valueLabel(el, value, { x: mid, y: value >= 0 ? from - size * 0.7 : to + size * 0.7 })
}

/** Bars and columns. Stacked series share one slot per category, others sit side by side. */
function layoutBars(el: ChartInput, out: ChartLayout, plot: Plot, segs: Segments) {
  const { horizontal, values, px, py } = plot
  const stacked = (el.stacked ?? "none") !== "none"
  const n = stacked ? 1 : Math.max(1, el.series.length)
  const barW = plot.catW / (n + 1.5)
  el.series.forEach((s, si) => {
    const offset = ((stacked ? 0 : si) - (n - 1) / 2) * barW
    segs[si]!.forEach((seg, ci) => {
      if (!seg) return
      const from = horizontal ? px(seg.lo, values) : py(seg.hi, values)
      const to = horizontal ? px(seg.hi, values) : py(seg.lo, values)
      const mid = plot.catCentre(ci) + offset
      const length = Math.max(0, to - from)
      const color = s.pointColors?.[ci] ?? s.color
      out.marks.push(
        horizontal
          ? { kind: "rect", x: from, y: mid - barW / 2, w: length, h: barW, color }
          : { kind: "rect", x: mid - barW / 2, y: from, w: barW, h: length, color },
      )
      if (s.labels)
        out.dataLabels.push(barLabel(el, s.values[ci] ?? 0, { from, to, mid, color, stacked }))
    })
  })
}

function layoutDots(el: ChartInput, out: ChartLayout, plot: Plot, xs: Scale) {
  const size = el.font.size
  for (const s of el.series) {
    s.values.forEach((v, i) => {
      const x = s.x?.[i] ?? i + 1
      if (v === null || v === undefined || x === null) return
      const cx = plot.px(x, xs)
      const cy = plot.py(v, plot.values)
      out.marks.push({ kind: "dot", x: cx, y: cy, r: size * 0.3, color: s.color })
      if (s.labels) out.dataLabels.push(valueLabel(el, v, { x: cx, y: cy - size * 0.8 }))
    })
  }
}

/** Lines, broken where a value is missing, with a dot on each value. */
function layoutLines(el: ChartInput, out: ChartLayout, plot: Plot, segs: Segments) {
  const size = el.font.size
  el.series.forEach((s, si) => {
    let d = ""
    const dots: ChartMark[] = []
    segs[si]!.forEach((seg, ci) => {
      if (!seg) return
      const x = plot.catCentre(ci)
      const y = plot.py(seg.end, plot.values)
      d += `${segs[si]![ci - 1] ? "L" : "M"}${round(x, 2)} ${round(y, 2)} `
      dots.push({ kind: "dot", x, y, r: size * 0.25, color: s.color })
      if (s.labels) out.dataLabels.push(valueLabel(el, s.values[ci], { x, y: y - size * 0.8 }))
    })
    if (d)
      out.marks.push({ kind: "line", d: d.trim(), color: s.color, width: Math.max(2, size * 0.2) })
    out.marks.push(...dots)
  })
}

/** Areas. Each series fills down to the one below it, or to zero. */
function layoutAreas(el: ChartInput, out: ChartLayout, plot: Plot, segs: Segments) {
  const { values, py } = plot
  el.series.forEach((s, si) => {
    const top: string[] = []
    const bottom: string[] = []
    segs[si]!.forEach((seg, ci) => {
      if (!seg) return
      const x = round(plot.catCentre(ci), 2)
      top.push(`${x} ${round(py(seg.hi, values), 2)}`)
      bottom.unshift(`${x} ${round(py(seg.lo, values), 2)}`)
      if (!s.labels) return
      const at = { x: plot.catCentre(ci), y: py((seg.lo + seg.hi) / 2, values) }
      out.dataLabels.push(valueLabel(el, s.values[ci], at))
    })
    if (top.length === 0) return
    const d = `M${top.join(" L")} L${bottom.join(" L")} Z`
    out.marks.push({ kind: "area", d, color: s.color })
  })
}

/** Everything inside `box` for a chart with axes. */
export function layoutAxes(el: ChartInput, out: ChartLayout, box: Box) {
  const plot = plotFor(el, box)
  layoutFrame(el, out, plot)
  if (plot.xs) {
    layoutDots(el, out, plot, plot.xs)
    return
  }
  const segs = stackSeries(
    el.series.map((s) => s.values),
    el.stacked ?? "none",
  )
  if (el.kind === "column" || el.kind === "bar") layoutBars(el, out, plot, segs)
  else if (el.kind === "line") layoutLines(el, out, plot, segs)
  else layoutAreas(el, out, plot, segs)
}
