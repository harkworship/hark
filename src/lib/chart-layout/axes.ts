/** The axes of a chart: their scales, gridlines and labels, and where a value lands on the plot. */
import { niceScale, numericDomain } from "./scale"
import { formatValue, widest } from "./text"
import type { Box, ChartInput, ChartLayout, Scale } from "./types"

/** The plot inside its labels, and where values and categories sit in it. */
export interface Plot {
  /** Bars that run left to right, so the value axis is along the bottom. */
  horizontal: boolean
  box: Box
  values: Scale
  /** Only a scatter chart has numbers along the bottom too. */
  xs: Scale | null
  categories: string[]
  /** The room one category gets. */
  catW: number
  catCentre: (i: number) => number
  px: (v: number, s: Scale) => number
  py: (v: number, s: Scale) => number
}

/** How many ticks fit in `length` with `each` to spare, from 3 to 8. */
const ticksIn = (length: number, each: number) =>
  Math.max(3, Math.min(8, Math.floor(length / each)))

/** The bottom axis of a scatter chart. */
function scatterScale(el: ChartInput, width: number): Scale {
  const xs = el.series
    .flatMap((s) => s.x ?? s.values.map((_, i) => i + 1))
    .filter((x): x is number => x !== null && Number.isFinite(x))
  const [min, max] = xs.length ? [Math.min(...xs), Math.max(...xs)] : [0, 1]
  return niceScale(min, max, { maxTicks: ticksIn(width, el.font.size * 5) })
}

function valueFormat(el: ChartInput): string | undefined {
  return el.axes?.format ?? (el.stacked === "percent" ? "0%" : undefined)
}

/** Where the middle of each category sits along its axis. An area chart runs edge to edge. */
function categoryCentre(el: ChartInput, box: Box, cats: number, catW: number) {
  if (el.kind === "area")
    return (i: number) => box.x + (cats > 1 ? (i / (cats - 1)) * box.w : box.w / 2)
  if (el.kind === "bar") return (i: number) => box.y + box.h - (i + 0.5) * catW
  return (i: number) => box.x + (i + 0.5) * catW
}

export function plotFor(el: ChartInput, box: Box): Plot {
  const size = el.font.size
  const horizontal = el.kind === "bar"
  const dom = numericDomain(el)
  const values = niceScale(dom.min, dom.max, {
    fixedMin: el.axes?.valueMin,
    fixedMax: el.axes?.valueMax,
    maxTicks: ticksIn(horizontal ? box.w : box.h, size * 4),
  })
  const cats = el.categories.length || Math.max(0, ...el.series.map((s) => s.values.length))
  const categories = Array.from({ length: cats }, (_, i) => el.categories[i] ?? String(i + 1))

  // Space for the labels on the left and along the bottom.
  const onLeft = horizontal ? categories : values.ticks.map((t) => formatValue(t, valueFormat(el)))
  const left = widest(onLeft, size) + size * 0.6
  const bottom = size * 1.8
  const plot = {
    x: box.x + left,
    y: box.y + size * 0.5,
    w: Math.max(1, box.w - left - size * 0.8),
    h: Math.max(1, box.h - bottom - size * 0.5),
  }
  const catW = (horizontal ? plot.h : plot.w) / Math.max(1, cats)
  return {
    horizontal,
    box: plot,
    values,
    xs: el.kind === "scatter" ? scatterScale(el, box.w) : null,
    categories,
    catW,
    catCentre: categoryCentre(el, plot, cats, catW),
    px: (v, s) => plot.x + ((v - s.min) / (s.max - s.min)) * plot.w,
    py: (v, s) => plot.y + plot.h - ((v - s.min) / (s.max - s.min)) * plot.h,
  }
}

/** Put labels and gridlines on the plot's edges. */
function edges(el: ChartInput, out: ChartLayout, { box }: Plot) {
  const size = el.font.size
  const grid = el.axes?.gridlines !== false
  return {
    labelBelow: (x: number, text: string) =>
      out.texts.push({ x, y: box.y + box.h + size * 1.1, text, anchor: "middle", size }),
    labelLeft: (y: number, text: string) =>
      out.texts.push({ x: box.x - size * 0.5, y, text, anchor: "end", size }),
    lineUp: (x: number) => {
      if (grid) out.grid.push({ x1: x, y1: box.y, x2: x, y2: box.y + box.h })
    },
    lineAcross: (y: number) => {
      if (grid) out.grid.push({ x1: box.x, y1: y, x2: box.x + box.w, y2: y })
    },
  }
}

/** The category names, leaving some out when they would run into each other. */
function categoryLabels(el: ChartInput, plot: Plot, on: ReturnType<typeof edges>) {
  const size = el.font.size
  const room = plot.horizontal ? Math.max(plot.catW, size * 1.6) : plot.catW * 0.95
  const every = Math.max(1, Math.ceil(widest(plot.categories, size) / Math.max(1, room)))
  plot.categories.forEach((name, i) => {
    if (i % every !== 0) return
    if (plot.horizontal) on.labelLeft(plot.catCentre(i), name)
    else on.labelBelow(plot.catCentre(i), name)
  })
}

/** The axis lines. The category axis sits at zero, which is the plot edge unless the data goes negative. */
function axisLines(out: ChartLayout, { box, values, xs, horizontal, px, py }: Plot) {
  const across = (y: number) => out.axes.push({ x1: box.x, y1: y, x2: box.x + box.w, y2: y })
  const up = (x: number) => out.axes.push({ x1: x, y1: box.y, x2: x, y2: box.y + box.h })
  const zero = Math.min(Math.max(0, values.min), values.max)
  if (horizontal) up(px(zero, values))
  else if (xs) {
    across(box.y + box.h)
    up(box.x)
  } else across(py(zero, values))
}

/** Gridlines, axis labels and axis lines. */
export function layoutFrame(el: ChartInput, out: ChartLayout, plot: Plot) {
  const on = edges(el, out, plot)
  for (const t of plot.values.ticks) {
    const text = formatValue(t, valueFormat(el))
    if (plot.horizontal) {
      const x = plot.px(t, plot.values)
      on.lineUp(x)
      on.labelBelow(x, text)
    } else {
      const y = plot.py(t, plot.values)
      on.lineAcross(y)
      on.labelLeft(y, text)
    }
  }
  if (plot.xs) {
    for (const t of plot.xs.ticks) {
      const x = plot.px(t, plot.xs)
      on.lineUp(x)
      on.labelBelow(x, formatValue(t))
    }
  } else categoryLabels(el, plot, on)
  axisLines(out, plot)
}
