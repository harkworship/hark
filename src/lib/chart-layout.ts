/** The geometry of a chart. The view only has to draw it. The parts live in `chart-layout/`. */
import { layoutLegend } from "./chart-layout/legend"
import { layoutAxes } from "./chart-layout/marks"
import { layoutPie } from "./chart-layout/pie"
import { sliceColors } from "./chart-layout/text"
import type { Box, ChartInput, ChartLayout } from "./chart-layout/types"

export { niceScale, pieAngles, stackSeries } from "./chart-layout/scale"
export { formatValue, PALETTE, sliceColors } from "./chart-layout/text"
export type * from "./chart-layout/types"

/** Draw the title and take its space out of `box`. */
function layoutTitle(el: ChartInput, out: ChartLayout, box: Box) {
  if (!el.title) return
  const size = el.font.size * 1.3
  const height = size * 1.6
  const at = { x: box.x + box.w / 2, y: box.y + height / 2 }
  out.texts.push({ ...at, text: el.title, anchor: "middle", size, weight: 700 })
  box.y += height
  box.h -= height
}

/**
 * All the geometry for a chart in its own w×h box, so the view only has to
 * draw it. Text widths are estimated, since there's no DOM here.
 */
export function layoutChart(el: ChartInput): ChartLayout {
  const { w, h } = el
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
  const pad = el.font.size * 0.7
  const box = { x: pad, y: pad, w: Math.max(1, w - pad * 2), h: Math.max(1, h - pad * 2) }
  layoutTitle(el, out, box)

  const isRound = el.kind === "pie" || el.kind === "doughnut"
  const first = el.series[0]
  const slices =
    isRound && first
      ? sliceColors(first.color, Math.max(el.categories.length, first.values.length)).map(
          (color, i) => first.pointColors?.[i] ?? color,
        )
      : []
  const items = isRound
    ? slices.map((color, i) => ({ name: el.categories[i] ?? String(i + 1), color }))
    : el.series.map((s) => ({ name: s.name, color: s.color }))
  layoutLegend(el, items, out, box)
  box.w = Math.max(1, box.w)
  box.h = Math.max(1, box.h)

  if (isRound) layoutPie(el, out, box, slices)
  else layoutAxes(el, out, box)
  return out
}
